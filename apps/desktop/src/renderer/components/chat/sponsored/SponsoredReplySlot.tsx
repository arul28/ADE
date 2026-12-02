import { useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, Coins, Eye, Megaphone, ShareNetwork, X } from "@phosphor-icons/react";
import type { AgentChatEventEnvelope } from "../../../../shared/types";
import { isGravityUrl, type CloudAccountState, type CloudSponsoredAd, type CloudSponsoredAdAnswer, type CloudSponsoredCardRules, type CloudSponsoredConsent, type CloudSponsoredFormat, type CloudSponsoredRouted } from "../../../../shared/adeCloud";
import { CLOUD_ADS_WORDS, cloudAdsFineLine, cloudAdsSaysOn, cloudAdsSentence, cloudAdsViewOf, cloudRoutedCardLabel, type CloudAdsView } from "../../../../shared/cloudAdPriceWords";
import { laneDisplayName } from "../../../../shared/laneDisplayName";
import { TIMED_NO_TURN_TRIES, TIMED_RETRY_MS, chatCardAnchor, noteChatCardAnchor, onNextInput, personActiveWithin, timedDueIn, timedNext } from "../../../state/sponsoredPresence";
import { cloudAccountGeneration, cloudAccountNow, noteSponsoredNoticeShown, refreshCloudAccount, setCloudSponsoredConsent, useCloudAccount, useCloudRoutedParent } from "../../../state/cloudAccountStore";
import { confirmDialog } from "../../ui/dialog";
import { openExternalUrl } from "../../../lib/openExternal";
import { Button } from "../../ui/Button";
import { keepCloudAds, setCloudAdsOn, showCloudAdsAnswerFailure } from "./cloudAdsAnswer";
import { holdSponsoredPlace, releaseSponsoredPlace, sponsoredPlaceFreeNow, sponsoredPlaceReplaceableIn, useOnScreen, useSponsoredPlaceFree, useSponsoredPlaceHolder } from "./sponsoredOnScreen";
import { SponsoredGravityCard, preloadGravityRenderer, type SponsoredGravityPlace } from "./SponsoredGravityCard";
import { SponsoredOutletsContext, useSponsoredOutlet } from "./sponsoredOutlets";
import { SPONSORED_TURN_FRESH_MS, lastFinishedTurn, lastUserMessage, runningTurnMessages, sentMessageText, sentTurn, sponsoredDevice, turnStartedAt } from "./sponsoredTurn";
import { useDocumentVisible, useSponsoredViewer } from "./useSponsoredViewer";
import "./sponsored.css";
import { BRAND } from "../../../../shared/brand";

/**
 * One sponsored card for a finished reply, in a Free-plan chat on an ADE
 * Cloud computer only (`docs/features/ade-cloud/README.md`, "Sponsored cards
 * and the Index"). The server names the format (`CloudSponsoredFormat`): a
 * card under the reply, a card docked above the prompt box, or one linked
 * sentence at the end of the reply. This slot asks for all three; the other two draw into the pane's
 * outlets (`sponsoredOutlets.tsx`), and a pane without them gets the card
 * under the reply. Nothing of a card ever reaches the agent.
 *
 * The account server decides everything (`gravity.ts`): the switch, the plan,
 * the country, the account's answer, and that the chat's computer is one of
 * the account's ADE Cloud computers. This slot only asks at the right moment,
 * twice per turn, both under the turn's id:
 * - when the turn's message is sent (`phase: "send"`), in parallel with the
 *   model, while the window and pane are visible, wherever the chat is
 *   scrolled. Only a turn whose first message carries its id; a message sent
 *   during the turn shares it. The server asks Gravity then and keeps the
 *   answer; nothing of it draws here.
 * - when the turn finished well, while the card's place is on screen, as
 *   before. This is the only answer that draws: the server checks every rule
 *   again, counts the ad price proof and delivers the notice, then reads the
 *   answer it kept, with no second request.
 * A failed or stopped turn asks nothing at its end. Gravity's view link goes
 * once half of the card is on screen. Nothing here rewards a view or a click.
 *
 * An ADE Free Models chat (`shared/adeFreeModels.ts`) shows the same cards on
 * any machine and any plan, once the account said yes to their sheet: those
 * models are paid for by these cards. It asks in the free models' own format,
 * and never shows the Free plan's question or notice (the sheet was the
 * question). It names the chat's DAEX Cloud computer and the cloud iPhone it
 * holds, as any chat does: under Pricing v3 the server counts the request as
 * the proof that gives them the ad price. On the person's own computer both
 * are null.
 *
 * Pricing v3 (the account state carries `pricing`): ads show in chats on a
 * cloud computer on every plan, and in a chat on the person's own computer
 * that holds the account's cloud iPhone (`phoneId`). The first finished reply
 * shows the ads notice instead of an ad (`CloudAdsNoticeCard`); its answer is
 * saved with `noticeSeen` on the account, so it never shows again on any
 * device. After that, ads only while `pricing.ads.on`.
 *
 * Where ads start on and the server delivers the notice itself (`noticeDue`
 * present), a reply asks for its ad while ads are on or the notice is due:
 * that request is what keeps the price with ads past the first 24 hours. The
 * first reply asked while the notice was due shows the notice, whatever its
 * answer (`notice`, an ad, a failure); the account is read again so the next
 * reply shows an ad, as after "Keep ads", with no answer saved.
 *
 * Never mounted in a subagent view, a CLI terminal, the Work list, or a
 * notification; on the person's own machine (no ADE Cloud lane for its pin)
 * only for a DAEX Free Models chat, under Pricing v3 a chat holding the
 * cloud iPhone, or (`SponsoredRoutedSlot`) a chat the server names as one
 * that made a lane on DAEX Cloud: its routed card's request sends Gravity
 * that chat's last message and reply, with ads on and the notice shown.
 */

const ANSWER_CACHE_LIMIT = 50;
const NOT_CLOUD_RETRY_MS = 12_000;
/** Answers that hold for the rest of the turn: no more timed asks in it (a routed ask waits `ROUTED_STOP_MS`). `limit` says when it passes (`retryInMs`). */
const TIMED_STOPS = new Set<CloudSponsoredAdAnswer["reason"]>(["off", "plan", "country", "consent", "not_cloud", "notice", "unverified"]);
/** Each running turn's `no_turn` answers to its timed asks, by `${sessionId}:${turnId}` (`TIMED_NO_TURN_TRIES`). */
const timedNoTurn = new Map<string, number>();
/** How long a finished reply's end may take to mount before an inline card goes under the reply instead. */
const INLINE_HOST_WAIT_MS = 1_500;

const answers = new Map<string, Promise<CloudSponsoredAdAnswer>>();
const viewedAds = new Set<string>();
/** Gravity's viewability rule: half of the card on screen for a full second. */
const SPONSORED_VIEWABLE_MS = 1_000;

/** One of a card's Gravity links, once per key. Not delivered (offline): the next look at the card sends it again. */
function sendSponsoredLink(key: string, url: string | null): void {
  if (!url || viewedAds.has(key)) return;
  viewedAds.add(key);
  void window.ade?.cloud?.sponsoredViewed?.(url)?.then((delivered) => {
    if (!delivered) viewedAds.delete(key);
  }, () => viewedAds.delete(key));
}

/** The card's view link with Gravity's viewability event, named as ADE's own renderer (Gravity's renderers send `sdk`/`sv` too). */
function sponsoredViewabilityUrl(impUrl: string, ev: "measured" | "viewable"): string | null {
  try {
    const url = new URL(impUrl);
    url.searchParams.append("ev", ev);
    url.searchParams.append("sdk", "ade-js");
    url.searchParams.append("sv", "1");
    return url.toString();
  } catch {
    return null; // Never: the server sends only Gravity's own https links.
  }
}
const hiddenTurns = new Set<string>();
/**
 * The reply that delivered the ads notice in this window (`noticeDue`), for
 * the account signed in then: only it shows the notice, so the card never
 * comes back in the chat once delivered.
 */
let noticeDelivery: { generation: number; turnKey: string } | null = null;

function noticeDeliveryTurn(): string | null {
  return noticeDelivery && noticeDelivery.generation === cloudAccountGeneration() ? noticeDelivery.turnKey : null;
}
/**
 * Replies that showed the notice that cards are on (`startsOn`): false while
 * it shows, true once the person dismissed it. That reply asks for no card:
 * the notice holds its place.
 */
const noticeTurns = new Map<string, boolean>();
/** Replies whose inline card went under the reply (no end to draw into): kept for the run, so a remount asks and draws the same. */
const belowReplyTurns = new Set<string>();
/**
 * The format each reply's card was asked in. A reply keeps it for the run,
 * through a format change or a remount: its card's placement (and the inline
 * length limit) came with that ask. A new format applies to later replies.
 */
const askedFormats = new Map<string, CloudSponsoredFormat>();

function noteAsked(turnKey: string, format: CloudSponsoredFormat): void {
  if (askedFormats.has(turnKey)) return;
  askedFormats.set(turnKey, format);
  if (askedFormats.size > ANSWER_CACHE_LIMIT) askedFormats.delete(askedFormats.keys().next().value as string);
}

/**
 * The turns whose card was asked for when their message was sent
 * (`phase: "send"`), by `${sessionId}:${turnId}`: true while that ask runs.
 * The ask at the turn's end waits for it, so it reads the answer the server
 * kept instead of meeting the claim still open.
 */
const sentAsks = new Map<string, boolean>();
const sentAskListeners = new Set<() => void>();
let sentAskVersion = 0;

function noteSentAsk(key: string, running: boolean): void {
  sentAsks.delete(key);
  sentAsks.set(key, running);
  if (sentAsks.size > ANSWER_CACHE_LIMIT) sentAsks.delete(sentAsks.keys().next().value as string);
  sentAskVersion += 1;
  for (const listener of sentAskListeners) listener();
}

function subscribeSentAsks(listener: () => void): () => void {
  sentAskListeners.add(listener);
  return () => sentAskListeners.delete(listener);
}

/** Redraws when an ask made at a send settles. */
function useSentAskVersion(): number {
  return useSyncExternalStore(subscribeSentAsks, () => sentAskVersion, () => 0);
}

/** Replies whose reply's end mounted at least once: an inline card waits for it to scroll back in, never falls back. */
const inlineHostSeen = new Set<string>();

function askOnce(key: string, ask: () => Promise<CloudSponsoredAdAnswer>): Promise<CloudSponsoredAdAnswer> {
  const known = answers.get(key);
  if (known) return known;
  const pending = ask()
    .catch((): CloudSponsoredAdAnswer => ({ ad: null, reason: "unavailable" }))
    .then((answer) => {
      // A failed ask (Gravity down, offline) is not the turn's answer: the
      // server freed the turn, so the next look asks again.
      if (answer.reason === "unavailable" && answers.get(key) === pending) answers.delete(key);
      return answer;
    });
  answers.set(key, pending);
  if (answers.size > ANSWER_CACHE_LIMIT) answers.delete(answers.keys().next().value as string);
  return pending;
}

export type SponsoredReplySlotProps = {
  /** The ADE Cloud lane computer the chat runs on (`useAdeCloudLaneForBinding` of its pin); null on the person's own machine. */
  instanceId: string | null;
  sessionId: string | null;
  events: readonly AgentChatEventEnvelope[];
  turnActive: boolean;
  /** The pane is on screen (its tile is visible): a hidden pane neither asks nor counts as watched. */
  paneVisible: boolean;
  /** The chat runs on an ADE Free Model: its cards follow that answer, on any machine and plan. */
  freeModelChat?: boolean;
  /** Pricing v3: the account's live cloud iPhone, when this chat holds it (`useCloudPhoneHeldBy`); else null. */
  phoneId?: string | null;
  /**
   * True while the message list shows a historical slice detached from the live
   * tail (`hasNewerHistory`). Cards docked above the prompt box (`above_prompt`
   * and timed/routed cards) stay visible; `below_reply`, `inline` fallback, and
   * consent/notice cards wait until the reader returns to the tail.
   */
  tailDetached?: boolean;
};

export function SponsoredReplySlot(props: SponsoredReplySlotProps) {
  const { instanceId, sessionId, events, turnActive, paneVisible, freeModelChat = false, phoneId = null } = props;
  // A chat on the person's own machine reads the account only once the server names it as one that made a lane
  // (a routed card's chat); else, as before routed cards, only a chat a card can show in reads it. Until then it
  // only reads the account at a moment (`useCloudRoutedParent`: its mount on a cold start, a turn's end).
  const local = !instanceId && !freeModelChat && !phoneId;
  const routedParent = useCloudRoutedParent(sessionId, local, turnActive);
  const account = useCloudAccount(Boolean(sessionId && (!local || routedParent)));
  if (!sessionId) return null;
  const rules = account?.sponsoredCards ?? null;
  const view = cloudAdsViewOf(account);
  // A card for a lane this chat made on its own cloud computer (`phase: "routed"`): only in a chat the server names
  // as one that made a lane, with ads on and the notice already shown here. A DAEX Free Models chat's own
  // exception never makes one.
  const routedRules = rules?.routed;
  const routed = routedRules && routedRules.parentChats.includes(sessionId) && view?.available && view.on && (view.noticeSeen || view.noticeDue === false) ? (
    <SponsoredRoutedSlot
      instanceId={instanceId}
      sessionId={sessionId}
      events={events}
      turnActive={turnActive}
      paneVisible={paneVisible}
      activeMs={rules.activeMinutes * 60_000}
      gapMs={routedRules.gapMinutes * 60_000}
      windowMs={view.windowMinutes * 60_000}
      test={account?.sponsored?.test === true}
    />
  ) : null;
  // One tree whether or not the routed slot is there: the chat's own slot never mounts again when it flips.
  return (
    <>
      <SponsoredOwnSlot {...props} sessionId={sessionId} account={account} />
      {routed}
    </>
  );
}

/** The chat's own cards: a reply's, and under timed cards a running turn's. */
function SponsoredOwnSlot({ instanceId, sessionId, events, turnActive, paneVisible, freeModelChat = false, phoneId = null, tailDetached = false, account }: SponsoredReplySlotProps & { sessionId: string; account: CloudAccountState | null }) {
  const sponsored = account?.sponsored;
  const cardRules = account?.sponsoredCards ?? null;
  // The Free plan's cards on this ADE Cloud computer: the Index still hears that someone watches it.
  const cloudCardsOn = Boolean(instanceId && sponsored?.ads && sponsored.consent !== "declined");
  if (freeModelChat) {
    const freeModels = account?.freeModels;
    // No yes, no free-model chat to show a card in: the server refuses its requests.
    if (freeModels?.consent !== "granted") return null;
    return (
      <SponsoredReplySlotOn
        instanceId={instanceId}
        phoneId={phoneId}
        viewerInstanceId={cloudCardsOn ? instanceId : null}
        sessionId={sessionId}
        events={events}
        turnActive={turnActive}
        paneVisible={paneVisible}
        tailDetached={tailDetached}
        cardRules={cardRules}
        consent="granted"
        startsOn={false}
        test={freeModels.test}
        smallNeedsCards={false}
        confirmYes={false}
        format={freeModels.format ?? "below_reply"}
        pausedRecovery
      />
    );
  }
  const view = cloudAdsViewOf(account);
  if (view && account) {
    // Pricing v3: one notice per account, then ads while the switch is on. Where the server delivers
    // the notice (`noticeDue` present), replies ask while ads are on or the notice is due; elsewhere
    // (ask-first places, an older server) the notice shows on each reply until answered.
    const delivers = view.startsOn && !view.noticeSeen && view.noticeDue !== undefined;
    const asks = view.noticeSeen ? view.on : delivers && (view.on || view.noticeDue === true);
    if ((!instanceId && !phoneId) || !view.available || (view.noticeSeen && !view.on)) return null;
    return (
      <SponsoredReplySlotOn
        instanceId={instanceId}
        phoneId={phoneId}
        viewerInstanceId={instanceId}
        sessionId={sessionId}
        events={events}
        turnActive={turnActive}
        paneVisible={paneVisible}
        tailDetached={tailDetached}
        cardRules={cardRules}
        consent={asks ? "granted" : null}
        startsOn={false}
        test={sponsored?.test === true}
        smallNeedsCards={false}
        confirmYes={false}
        format={sponsored?.format ?? "below_reply"}
        pricingV3
        adsNotice={view.noticeSeen ? null : { view, account }}
        noticeDelivers={delivers}
        noticeDue={view.noticeDue === true}
      />
    );
  }
  if (!instanceId || !sponsored || !cloudCardsOn) return null;
  return (
    <SponsoredReplySlotOn
      instanceId={instanceId}
      viewerInstanceId={instanceId}
      sessionId={sessionId}
      events={events}
      turnActive={turnActive}
      paneVisible={paneVisible}
      tailDetached={tailDetached}
      cardRules={cardRules}
      consent={sponsored.consent}
      startsOn={sponsored.startsOn === true}
      test={sponsored.test}
      smallNeedsCards={sponsored.smallNeedsCards === true}
      confirmYes={sponsored.confirmYes === true}
      format={sponsored.format ?? "below_reply"}
    />
  );
}

function SponsoredReplySlotOn({
  instanceId,
  viewerInstanceId,
  sessionId,
  events,
  turnActive,
  paneVisible,
  tailDetached = false,
  consent,
  startsOn,
  test,
  smallNeedsCards,
  confirmYes,
  format,
  pausedRecovery = false,
  phoneId = null,
  pricingV3 = false,
  adsNotice = null,
  noticeDelivers = false,
  noticeDue = false,
  cardRules,
}: Omit<SponsoredReplySlotProps, "instanceId" | "sessionId" | "freeModelChat"> & {
  /** Timed and routed cards, as the account server sends them (`CloudAccountState.sponsoredCards`); null while off. */
  cardRules: CloudSponsoredCardRules | null;
  /** The account has Pricing v3: no old question or notice, only `adsNotice`. */
  pricingV3?: boolean;
  /** Pricing v3, before the account saw the ads notice: the notice shows under the reply instead of the old question. */
  adsNotice?: { view: CloudAdsView; account: Pick<CloudAccountState, "sponsored" | "sponsoredCards"> } | null;
  /** Pricing v3, the server delivers the notice: it shows only on the reply that delivered it. */
  noticeDelivers?: boolean;
  /** The account read says the next reply's ad request delivers the notice. */
  noticeDue?: boolean;
  /** An ADE Free Models chat: a reply refused for no cards still gets its card (`lastFinishedTurn`). */
  pausedRecovery?: boolean;
  /** The ADE Cloud computer the chat runs on, which the card's request names (its ad price's proof); null on the person's own machine. */
  instanceId: string | null;
  /** The ADE Cloud computer whose Index hears that someone watches it, or null. */
  viewerInstanceId: string | null;
  sessionId: string;
  consent: CloudSponsoredConsent | null;
  /** Cards start on for this person: the notice that they are on shows instead of the question. */
  startsOn: boolean;
  test: boolean;
  smallNeedsCards: boolean;
  /** A yes is confirmed a second time (`CloudSponsoredState.confirmYes`). */
  confirmYes: boolean;
  format: CloudSponsoredFormat;
}) {
  const visible = useDocumentVisible() && paneVisible;
  // A timed card's ask needs a person at this window (`sponsoredPresence.ts`). The ask at the send and the
  // reply's ask (its proof) never do: they are as before timed cards, whatever the settings.
  const presenceMs = cardRules?.timed ? cardRules.activeMinutes * 60_000 : null;
  const timedEveryMs = cardRules?.timed ? cardRules.timed.everyMinutes * 60_000 : null;
  // The scan runs only between turns; while one streams there is no card.
  const turn = useMemo(() => (turnActive ? null : lastFinishedTurn(events, { pausedRecovery })), [events, turnActive, pausedRecovery]);
  const fresh = turn != null && Date.now() - turn.finishedAt < SPONSORED_TURN_FRESH_MS;
  const turnKey = turn ? `${sessionId}:${turn.turnId}` : null;
  // The ask made when this turn's message was sent is still on its way: the ask at its end waits.
  useSentAskVersion();
  const sendRunning = turnKey !== null && sentAsks.get(turnKey) === true;
  // The turn running now: its card is asked for at once, in parallel with the model. Looked for only
  // until that ask went or can't go for this turn (`sendDone`), and only while it may go (a yes, the
  // window and pane visible, no notice due): no scan of the turn on every streamed batch.
  const [sendDone, setSendDone] = useState(false);
  useEffect(() => {
    if (!turnActive) setSendDone(false);
  }, [turnActive]);
  const mayAskAtSend = turnActive && !sendDone && consent === "granted" && visible && !(noticeDelivers && noticeDue);
  const sent = useMemo(() => (mayAskAtSend ? sentTurn(events) : null), [events, mayAskAtSend]);
  const [hidden, setHidden] = useState(() => (turnKey ? hiddenTurns.has(turnKey) : false));
  useEffect(() => setHidden(turnKey ? hiddenTurns.has(turnKey) : false), [turnKey]);
  const [notice, setNotice] = useState(() => (turnKey ? noticeTurns.get(turnKey) : undefined));
  useEffect(() => setNotice(turnKey ? noticeTurns.get(turnKey) : undefined), [turnKey]);

  // The latest finished reply, kept while the next one runs: the docked card stays only if it is that reply's.
  const [lastTurnKey, setLastTurnKey] = useState<string | null>(null);
  useEffect(() => {
    if (turnKey) setLastTurnKey(turnKey);
  }, [turnKey]);

  // Where the card draws: the dock, the reply's end, or (no such place in this pane) under the reply.
  const outlets = useContext(SponsoredOutletsContext);
  const turnFormat = (turnKey ? askedFormats.get(turnKey) : undefined) ?? format;
  const wantedPlace = !outlets || turnFormat === "below_reply" ? null : turnFormat === "above_prompt" ? "dock" : "inline";
  const target = useSponsoredOutlet(outlets, wantedPlace, turn?.turnId ?? null);
  // A reply that ends without text (a tool call last) has no end to draw into: its card goes under the
  // reply, and stays there even if an end mounts later. One not asked for yet is asked as a card under
  // the reply; one asked inline when its message was sent stays the inline line, drawn under the reply.
  const [noInlineHost, setNoInlineHost] = useState<string | null>(null);
  useEffect(() => {
    if (target && turnKey && wantedPlace === "inline") {
      inlineHostSeen.add(turnKey);
      if (inlineHostSeen.size > ANSWER_CACHE_LIMIT) inlineHostSeen.delete(inlineHostSeen.values().next().value as string);
    }
  }, [target, turnKey, wantedPlace]);
  useEffect(() => {
    // Only while the reply's end never mounted: an inline card shown there waits for it to scroll back in.
    // While viewing a detached historical slice, the latest reply is off-screen on purpose — never fall back to below_reply.
    if (tailDetached || wantedPlace !== "inline" || target || !turnKey || belowReplyTurns.has(turnKey) || inlineHostSeen.has(turnKey)) return;
    const timer = window.setTimeout(() => {
      belowReplyTurns.add(turnKey);
      if (belowReplyTurns.size > ANSWER_CACHE_LIMIT) belowReplyTurns.delete(belowReplyTurns.keys().next().value as string);
      setNoInlineHost(turnKey);
    }, INLINE_HOST_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [tailDetached, wantedPlace, target, turnKey]);
  const fellBack = turnKey !== null && (noInlineHost === turnKey || belowReplyTurns.has(turnKey));
  const place = wantedPlace === "inline" && fellBack ? null : wantedPlace;
  const shownFormat: CloudSponsoredFormat = place ? turnFormat : (turnKey ? askedFormats.get(turnKey) : undefined) ?? "below_reply";
  const targetReady = place === null || target !== null;

  // A card shows only while its place is on screen: under the reply (the
  // region, card included), the reply's end (the outlet itself), or the dock,
  // which is on screen while the pane is.
  const regionRef = useRef<HTMLDivElement | null>(null);
  const targetRef = useMemo(() => ({ current: target }), [target]);
  const wanted = fresh && !hidden && visible;
  const onScreen = useOnScreen(regionRef, 0, wanted && !tailDetached) && !tailDetached;
  const targetOnScreen = useOnScreen(targetRef, 0, wanted && !tailDetached && place === "inline") && !tailDetached;
  const seen = place === "dock" ? wanted : place === "inline" ? targetOnScreen : onScreen;

  // Someone is watching this computer's chat: the Index may answer its agents.
  // Shown only until a no (see `SponsoredReplySlot`), so it reports while unanswered too (`useSponsoredViewer`).
  useSponsoredViewer(viewerInstanceId, visible);

  // One sponsored card on screen in the whole window. A pane whose place
  // another card holds doesn't even ask at the reply's end: its card could
  // never show. The ask at the send draws nothing, so it doesn't wait.
  const slotId = useId();
  const holder = useSponsoredPlaceHolder();
  // A routed card holds the place yielding (`SponsoredRoutedSlot`): this chat's own card comes first.
  const placeFree = useSponsoredPlaceFree(slotId);

  // The card asked for when the turn's message is sent, so the server holds its answer for the turn's
  // end: the turn's own card request, which backs the chat's computer and opens the turn for timed cards.
  // It goes while the answer is yes and the window and pane are visible (a person at this window), never
  // where the server delivers the notice at the reply's end, wherever the chat is scrolled and whatever
  // card holds the window's one place: it proves nothing and draws nothing. Its card draws only through
  // the ask at the reply's end, while its place is on screen and free, and its view link only once seen.
  const sendFormat: CloudSponsoredFormat = !outlets || format === "below_reply" ? "below_reply" : format;
  const sentKey = sent?.turnId ? `${sessionId}:${sent.turnId}` : null;
  const sentRef = useRef({ sent, events });
  sentRef.current = { sent, events };
  // Once per turn (`sentAsks`): a turn with no id at its send, or one already asked for, is done here.
  const askAtSend = sentKey !== null && !sentAsks.has(sentKey);
  useEffect(() => {
    if (sent && !askAtSend) setSendDone(true);
  }, [sent, askAtSend]);
  useEffect(() => {
    const { sent, events: sentEvents } = sentRef.current;
    if (!askAtSend || !sent?.turnId || !sentKey) return;
    const key = sentKey;
    if (sentAsks.has(key)) return;
    const askAd = window.ade?.cloud?.sponsoredAd;
    if (!askAd) return;
    noteAsked(key, sendFormat);
    noteSentAsk(key, true);
    setSendDone(true);
    // No card anchor here: a window that opens on a turn already running asks now, but the turn's timed
    // minutes count from its real start (`turnStartedAt`), as the server's own send mark does.
    void askAd({
      instanceId,
      ...(phoneId ? { phoneId } : {}),
      chatId: sessionId,
      turnId: sent.turnId,
      phase: "send",
      messages: sentMessageText(sentEvents, sent),
      device: sponsoredDevice(),
      format: askedFormats.get(key) ?? sendFormat,
      surface: "desktop",
      renderer: "web1",
    })
      .catch((): CloudSponsoredAdAnswer => ({ ad: null, reason: "unavailable" }))
      .then(() => {
        noteSentAsk(key, false);
        // A free-model chat's card request starts the account's no-ads meter over on the server:
        // read the account again so a slowed or paused note goes at once.
        if (pausedRecovery && cloudAccountNow()?.freeModels?.throttle) refreshCloudAccount();
      });
  }, [askAtSend, sentKey, sessionId, instanceId, phoneId, sendFormat, pausedRecovery]);

  // The card renderer's code loads once a chat that can show a card is open, not when the first card comes.
  useEffect(() => {
    if (consent === "granted" && format !== "inline") preloadGravityRenderer();
  }, [consent, format]);

  const [ad, setAd] = useState<{ key: string; turnId: string; format: CloudSponsoredFormat; ad: CloudSponsoredAd } | null>(null);
  // A running turn's timed card (`phase: "timed"`), under the server's key; see the timed ask below.
  const [timedAd, setTimedAd] = useState<{ key: string; ad: CloudSponsoredAd } | null>(null);
  // The reply that delivered the notice (module-wide, for every pane); this state only redraws on it.
  const [, setDeliveredOn] = useState<string | null>(null);
  // A chat's first reply can be asked about before its computer saved the
  // chat's copy (`not_cloud`): one more ask a little later, never more.
  const [askAgain, setAskAgain] = useState<string | null>(null);
  useEffect(() => {
    if (consent !== "granted" || notice !== undefined || !wanted || !seen || !targetReady || !placeFree || !turn || !turnKey || sendRunning) return;
    if (ad?.key === turnKey) return;
    const askAd = window.ade?.cloud?.sponsoredAd;
    if (!askAd) return;
    let live = true;
    let timer: number | null = null;
    // The first reply asked while the notice is due delivers it: it shows the notice, whatever the answer.
    if (noticeDelivers && noticeDue && noticeDeliveryTurn() === null) {
      noticeDelivery = { generation: cloudAccountGeneration(), turnKey };
      setDeliveredOn(turnKey);
    }
    const delivering = noticeDelivers && noticeDeliveryTurn() === turnKey;
    if (!answers.has(turnKey)) noteChatCardAnchor(sessionId);
    noteAsked(turnKey, shownFormat);
    const askedFormat = askedFormats.get(turnKey) ?? shownFormat;
    const input = {
      instanceId,
      ...(phoneId ? { phoneId } : {}),
      chatId: sessionId,
      turnId: turn.turnId,
      messages: turn.messages,
      device: sponsoredDevice(),
      format: askedFormat,
      surface: "desktop" as const,
      renderer: "web1" as const,
    };
    // Asked at the reply's end as before, asked at the send or not: this ask is the reply's ad price
    // proof and delivers the notice, and its answer is the only one that draws (after a send's ask, the
    // server's kept answer, with no request to Gravity).
    void askOnce(turnKey, () => askAd(input))
      .then((answer) => {
        // A free-model chat's ad request resets the account's no-ads meter on the server:
        // read the account again so a slowed or paused note goes at once, not at the next refresh.
        if (pausedRecovery && cloudAccountNow()?.freeModels?.throttle) refreshCloudAccount();
        // The notice was delivered (or may have been, for a lost answer): read `noticeDue` again, so the
        // next reply asks for an ad.
        if (delivering) refreshCloudAccount();
        if (!live) return;
        if (answer.ad && isGravityUrl(answer.ad.clickUrl)) {
          setAd({ key: turnKey, turnId: turn.turnId, format: askedFormat, ad: answer.ad });
          // The reply's own card draws: a timed card of the turn gives way to it.
          setTimedAd(null);
        } else if (answer.reason === "not_cloud" && askAgain !== turnKey) {
          timer = window.setTimeout(() => {
            answers.delete(turnKey);
            setAskAgain(turnKey);
          }, NOT_CLOUD_RETRY_MS);
        }
      });
    return () => {
      live = false;
      if (timer != null) window.clearTimeout(timer);
    };
  }, [consent, notice, wanted, seen, targetReady, placeFree, turn, turnKey, sendRunning, ad?.key, instanceId, phoneId, sessionId, askAgain, shownFormat, pausedRecovery, noticeDelivers, noticeDue]);

  // Timed cards (`CloudSponsoredCardRules.timed`): while a turn runs in this chat and a person is here,
  // one card docked above the prompt box every so many minutes after the chat's last card request or
  // sent message. The server keeps the real spacing by its own clock (`too_soon` says when); this
  // window only asks at about the right time. One timer while a turn runs; none otherwise.
  const dock = useSponsoredOutlet(outlets, timedEveryMs != null ? "dock" : null, null);
  useEffect(() => {
    // A new turn: the last turn's timed card is done; its own comes after the minutes.
    if (turnActive) setTimedAd(null);
  }, [turnActive]);
  const timedRef = useRef({ events, placeFree });
  timedRef.current = { events, placeFree };
  const mayTime = timedEveryMs != null && presenceMs != null && turnActive && consent === "granted" && visible && dock !== null && !(noticeDelivers && noticeDue);
  useEffect(() => {
    if (!mayTime || timedEveryMs == null || presenceMs == null) return;
    const askAd = window.ade?.cloud?.sponsoredAd;
    if (!askAd) return;
    const askTimed = askAd;
    let live = true;
    let timer: number | null = null;
    let cancelInput: (() => void) | null = null;
    let cancelSent: (() => void) | null = null;
    const later = (inMs: number) => {
      timer = window.setTimeout(fire, Math.max(1_000, inMs));
    };
    function fire() {
      timer = null;
      cancelSent?.();
      cancelSent = null;
      if (!live || timedEveryMs == null || presenceMs == null) return;
      const { events: now, placeFree: free } = timedRef.current;
      const running = sentTurn(now);
      if (!running) return later(TIMED_RETRY_MS);
      // A turn that named no id has no ask at its send on the server: no timed card in it.
      if (!running.turnId) return;
      const turnId = running.turnId;
      const sendKey = `${sessionId}:${turnId}`;
      // The turn's `no_turn` answers used up: none more in it, whatever restarts this effect.
      if ((timedNoTurn.get(sendKey) ?? 0) > TIMED_NO_TURN_TRIES) return;
      // Never before this window's ask at the turn's send was answered: that ask is what the server's timed
      // claim looks for, and one that has not gone yet (its turn not named yet) still may.
      if (sentAsks.get(sendKey) !== false) {
        cancelSent = subscribeSentAsks(() => {
          if (sentAsks.get(sendKey) !== false) return;
          if (timer != null) window.clearTimeout(timer);
          fire();
        });
        return later(TIMED_RETRY_MS);
      }
      // The minutes count from the turn's own start (its first message, from the chat's events) or the chat's
      // last card request in this window, whichever is later; the server's own clock decides (`too_soon`).
      const due = timedDueIn(chatCardAnchor(sessionId), turnStartedAt(now, running), timedEveryMs, Date.now());
      if (due > 0) return later(due);
      if (!personActiveWithin(presenceMs)) {
        cancelInput = onNextInput(() => {
          cancelInput = null;
          fire();
        });
        return;
      }
      if (!free) return later(TIMED_RETRY_MS);
      void askTimed({
        instanceId,
        ...(phoneId ? { phoneId } : {}),
        chatId: sessionId,
        turnId,
        phase: "timed",
        messages: runningTurnMessages(now, running),
        device: sponsoredDevice(),
        format: "above_prompt",
        surface: "desktop",
        renderer: "web1",
      })
        .then((answer): CloudSponsoredAdAnswer | null => answer, () => null)
        .then((answer) => {
          // A free-model chat's card request starts the account's no-ads meter over on the server.
          if (answer && pausedRecovery && cloudAccountNow()?.freeModels?.throttle) refreshCloudAccount();
          if (!live || timedEveryMs == null) return;
          // `no_turn` is not the turn's last word: the server may not have its send yet (`TIMED_NO_TURN_TRIES`).
          const noTurnTries = answer?.reason === "no_turn" ? (timedNoTurn.get(sendKey) ?? 0) + 1 : 0;
          if (noTurnTries > 0) {
            timedNoTurn.delete(sendKey);
            timedNoTurn.set(sendKey, noTurnTries);
            if (timedNoTurn.size > ANSWER_CACHE_LIMIT) timedNoTurn.delete(timedNoTurn.keys().next().value as string);
          }
          const next = timedNext(answer, TIMED_STOPS, timedEveryMs, Date.now(), noTurnTries);
          if (next.anchor != null) noteChatCardAnchor(sessionId, next.anchor);
          if (answer?.ad && answer.key && isGravityUrl(answer.ad.clickUrl)) setTimedAd({ key: answer.key, ad: answer.ad });
          if (next.stop) return;
          if (next.retryInMs != null) return later(next.retryInMs);
          fire();
        });
    }
    fire();
    return () => {
      live = false;
      if (timer != null) window.clearTimeout(timer);
      cancelInput?.();
      cancelSent?.();
    };
  }, [mayTime, timedEveryMs, presenceMs, sessionId, instanceId, phoneId, pausedRecovery]);
  const timedHideKey = timedAd ? `${sessionId}:${timedAd.key}` : null;
  // Only while its turn runs: the turn's end leaves the place to the reply's own card.
  const timedShows = timedAd !== null && turnActive && dock !== null && visible && timedHideKey !== null && !hiddenTurns.has(timedHideKey);

  const adShown = ad !== null && ad.key === turnKey && ad.format === shownFormat;
  // Where cards start on, the person is told instead of asked; the notice stays on its reply
  // (after saving it made the answer a yes) until dismissed. A turned-off notice unmounts the slot.
  // Pricing v3: the ads notice until the account saw it (on any device); its reply then asks no ad.
  // Where the server delivers it, only on the reply that did.
  const told = pricingV3
    ? adsNotice !== null && (!noticeDelivers || (turnKey !== null && turnKey === noticeDeliveryTurn()))
    : startsOn && consent === null;
  const noticeShowing = pricingV3 ? told : notice === undefined ? told : notice === false && (told || consent === "granted");
  const asking = !pricingV3 && consent === null && !startsOn && notice !== true;
  let showing: "consent" | "ad" | "timed" | null = null;
  // The question and the notice are always under the reply.
  if (wanted && onScreen && (asking || noticeShowing)) showing = "consent";
  else if (wanted && seen && adShown && targetReady) showing = "ad";
  // A running turn's timed card, docked until the next one replaces it, it is hidden, or the turn ends.
  else if (timedShows) showing = "timed";
  // The docked card stays while the next reply runs, and gives way to that reply's own.
  else if (place === "dock" && turnActive && target && visible && ad && ad.format === "above_prompt" && ad.key === lastTurnKey && !hiddenTurns.has(ad.key)) showing = "ad";

  // A reply's or a timed card names itself: a routed card may take its place once it was on screen a while.
  const shownCard = showing === "ad" ? ad?.key ?? null : showing === "timed" ? timedHideKey : null;
  useEffect(() => {
    if (showing) holdSponsoredPlace(slotId, { card: shownCard });
    else releaseSponsoredPlace(slotId);
  }, [showing, shownCard, slotId, holder]);
  useEffect(() => () => releaseSponsoredPlace(slotId), [slotId]);
  const holds = holder === slotId;

  // The notice, shown: saved once (so cards and free Small follow on every machine), and kept on this reply.
  useEffect(() => {
    if (!holds || showing !== "consent" || !told || !turnKey) return;
    if (!noticeTurns.has(turnKey)) {
      noticeTurns.set(turnKey, false);
      if (noticeTurns.size > ANSWER_CACHE_LIMIT) noticeTurns.delete(noticeTurns.keys().next().value as string);
      setNotice(false);
    }
    // Pricing v3 saves only the person's answer (`noticeSeen`), never the showing.
    if (!pricingV3) noteSponsoredNoticeShown();
  }, [holds, showing, told, turnKey, pricingV3]);
  const dismissNotice = () => {
    if (!turnKey) return;
    noticeTurns.set(turnKey, true);
    setNotice(true);
  };

  const hide = () => {
    if (!ad) return;
    hiddenTurns.add(ad.key);
    setHidden(true);
    // Counted once per reply for the formats' A/B test; nothing else is sent.
    void window.ade?.cloud?.sponsoredHide?.({ chatId: sessionId, turnId: ad.turnId }).catch(() => undefined);
  };
  const hideTimed = () => {
    if (!timedAd || !timedHideKey) return;
    hiddenTurns.add(timedHideKey);
    setTimedAd(null);
    // Kept under the server's key, so the hide names it.
    void window.ade?.cloud?.sponsoredHide?.({ chatId: sessionId, turnId: timedAd.key }).catch(() => undefined);
  };

  let card: React.ReactNode = null;
  const gravityAd = ad?.ad.gravity;
  if (holds && showing === "ad" && ad) {
    if (ad.format === "inline") {
      // The inline format is ADE's own linked sentence at the reply's end, never a card.
      card = <SponsoredInlineLine ad={ad.ad} test={test} onHide={hide} />;
    } else if (gravityAd && isGravityUrl(gravityAd.clickUrl)) {
      // Gravity's own renderer and design, in the card's place.
      card = <SponsoredGravityCard ad={gravityAd} place={GRAVITY_PLACE[ad.format]} brand={ad.ad.brand} onHide={hide} />;
    } else if (ad.format === "above_prompt") {
      // An answer without Gravity's ad (an older account server): ADE's own card.
      card = <SponsoredDockCard ad={ad.ad} test={test} onHide={hide} />;
    } else {
      card = <SponsoredAdCard ad={ad.ad} test={test} onHide={hide} />;
    }
  } else if (holds && showing === "timed" && timedAd && dock) {
    const timedGravity = timedAd.ad.gravity;
    card = createPortal(
      timedGravity && isGravityUrl(timedGravity.clickUrl)
        ? <SponsoredGravityCard ad={timedGravity} place="bottom_page" brand={timedAd.ad.brand} onHide={hideTimed} />
        : <SponsoredDockCard ad={timedAd.ad} test={test} onHide={hideTimed} />,
      dock,
    );
  }

  return (
    <div ref={regionRef} className={tailDetached ? undefined : "w-full max-w-[var(--chat-content-width,52rem)]"}>
      {tailDetached ? null : <div aria-hidden className="h-px w-full" />}
      {!tailDetached && holds && showing === "consent" && adsNotice ? (
        <CloudAdsNoticeCard view={adsNotice.view} account={adsNotice.account} />
      ) : !tailDetached && holds && showing === "consent" ? (
        <SponsoredConsentCard smallNeedsCards={smallNeedsCards} confirmYes={confirmYes} format={shownFormat} notice={noticeShowing} onDismiss={dismissNotice} />
      ) : null}
      {card && showing === "ad" && place && target
        ? (!tailDetached || place === "dock" ? createPortal(card, target) : null)
        : !tailDetached || showing === "timed" ? card : null}
    </div>
  );
}

/** A routed ask goes this long after the chat's reply ends or it comes in front, so its own card asks first. */
const ROUTED_SETTLE_MS = 4_000;
/** The slowest a routed ask repeats while the chat is in front and a person is here, unless the server says later (or a card shows: the gap). */
const ROUTED_FALLBACK_MS = 60_000;
/** Never two routed asks from one chat closer than this, however often it comes in front. */
const ROUTED_FLOOR_MS = 20_000;
const routedAskedAt = new Map<string, number>();
/** A refusal that won't pass soon (`TIMED_STOPS`): a routed ask waits this long, across the slot's restarts. */
const ROUTED_STOP_MS = 15 * 60_000;
/** A routed card may take the place from a chat's own reply or timed card on screen at least this long (one card at a time stays). */
const ROUTED_REPLACES_AFTER_MS = 2 * 60_000;
/** How a routed card holds the place: yielding, and replacing a chat's own card after a while, at once when owed long (`ROUTED_OWED_TAKES_MS`). */
const routedHold = (takes: boolean) => ({ yields: true, replacesAfterMs: takes ? 0 : ROUTED_REPLACES_AFTER_MS }) as const;
/** When each chat's next routed ask may go, as the last answer said: kept across the slot's restarts (a turn's end, the pane coming back). */
const routedNextAt = new Map<string, number>();
/** A new chat's computer may not have saved its copy yet (`not_cloud`): asked again this soon, this many times, before `ROUTED_STOP_MS`. */
const ROUTED_NOT_CLOUD_MS = 60_000;
const ROUTED_NOT_CLOUD_TRIES = 3;
const routedNotCloud = new Map<string, number>();
/** Past `ROUTED_NOT_CLOUD_TRIES`, still a minute while the chat's first turn runs and this long after it ends (its copy is saved by then). */
const ROUTED_FIRST_TURN_AFTER_MS = 2 * 60_000;
/** A card owed this long (`needs_text` each time) takes the place even from a chat's own card younger than `ROUTED_REPLACES_AFTER_MS`. */
const ROUTED_OWED_TAKES_MS = 5 * 60_000;
/** Since when each chat's routed card is owed without showing, by `sessionId`: kept across the slot's restarts. */
const routedOwedSince = new Map<string, number>();

/** Whether the chat is in its first turn, or ended it under `ROUTED_FIRST_TURN_AFTER_MS` ago. */
function inFirstTurn(events: readonly AgentChatEventEnvelope[], now: number): boolean {
  let endedAt: number | null = null;
  for (const { event, timestamp } of events) {
    if (event.type !== "done") continue;
    if (endedAt != null) return false;
    endedAt = Date.parse(timestamp);
  }
  return endedAt == null || !(now - endedAt >= ROUTED_FIRST_TURN_AFTER_MS);
}

/**
 * A card for a lane this chat made on its own cloud computer (`phase:
 * "routed"`, `CloudSponsoredCardRules.routed`), docked above the prompt box
 * with a line naming the lane. The server decides whether one is owed and
 * for which computer (`sponsoredCards.ts` `owedRoutedCard`); this slot only
 * asks at natural moments: a little after the chat's reply ends, when it comes
 * in front, and at most once a minute while it stays there with a person
 * here. Each ask goes first with no text: only when the server says a card is
 * owed (`needs_text`) does it go again with this chat's text. While a card
 * shows it keeps asking, no sooner than the account's gap: a newer card (the
 * same lane's next one, or another lane's turn) replaces it, and a card leaves
 * once its lane's ad window from it ended. It holds the window's one place
 * yielding: the chat's own card, or any other, takes it from a shown one,
 * which is then gone; a card that finds the place taken waits for it, or takes
 * it from a chat's own reply or timed card on screen for
 * `ROUTED_REPLACES_AFTER_MS`, or at once once it was owed
 * `ROUTED_OWED_TAKES_MS` (a chat whose own cards come more often never starves it).
 */
function SponsoredRoutedSlot({ instanceId, sessionId, events, turnActive, paneVisible, activeMs, gapMs, windowMs, test }: {
  instanceId: string | null;
  sessionId: string;
  events: readonly AgentChatEventEnvelope[];
  turnActive: boolean;
  paneVisible: boolean;
  activeMs: number;
  /** The account's gap between two timed or routed cards (`CloudSponsoredCardRules.routed.gapMinutes`). */
  gapMs: number;
  /** How long a card keeps its lane at the ad price (`CloudAdsState.windowMinutes`): its label is true that long. */
  windowMs: number;
  test: boolean;
}) {
  const visible = useDocumentVisible() && paneVisible;
  const outlets = useContext(SponsoredOutletsContext);
  const dock = useSponsoredOutlet(outlets, "dock", null);
  const slotId = useId();
  const holder = useSponsoredPlaceHolder();
  const placeFree = useSponsoredPlaceFree(slotId, true);
  // `proved`: the card's request counted for its lane, so its label is true.
  // `takes`: it was owed long enough to take the place from a chat's own card at once (`ROUTED_OWED_TAKES_MS`).
  const [card, setCard] = useState<{ key: string; ad: CloudSponsoredAd; routed: CloudSponsoredRouted; proved: boolean; receivedAt: number; takes: boolean } | null>(null);
  // Only between turns does the scan run; the reply's end is a moment to ask.
  const finished = useMemo(() => (turnActive ? null : lastFinishedTurn(events)), [events, turnActive]);
  const finishedId = finished?.turnId ?? null;
  const askRef = useRef({ events, finished, placeFree, gapMs });
  askRef.current = { events, finished, placeFree, gapMs };

  useEffect(() => {
    if (!visible || !dock) return;
    const askAd = window.ade?.cloud?.sponsoredAd;
    if (!askAd) return;
    const askRouted = askAd;
    let live = true;
    let timer: number | null = null;
    let cancelInput: (() => void) | null = null;
    const later = (inMs: number) => {
      timer = window.setTimeout(ask, Math.max(1_000, inMs));
    };
    function ask() {
      timer = null;
      if (!live) return;
      const since = Date.now() - (routedAskedAt.get(sessionId) ?? Number.NEGATIVE_INFINITY);
      if (since < ROUTED_FLOOR_MS) return later(ROUTED_FLOOR_MS - since);
      const waitFor = (routedNextAt.get(sessionId) ?? 0) - Date.now();
      if (waitFor > 0) return later(waitFor);
      if (!personActiveWithin(activeMs)) {
        cancelInput = onNextInput(() => {
          cancelInput = null;
          ask();
        });
        return;
      }
      routedAskedAt.set(sessionId, Date.now());
      if (routedAskedAt.size > ANSWER_CACHE_LIMIT) routedAskedAt.delete(routedAskedAt.keys().next().value as string);
      // First with no text: the server says whether a card is owed (`needs_text`) before any of the chat leaves.
      // Asked even while another card holds the place: a card owed long enough takes it (`ROUTED_OWED_TAKES_MS`).
      send(false);
    }
    /** The place free, or held by a chat's own card long enough for this routed card to take it. */
    const mayTake = (takes: boolean) => askRef.current.placeFree || sponsoredPlaceFreeNow(slotId, routedHold(takes));
    function send(withText: boolean, takes = false) {
      const { events: now, finished: done } = askRef.current;
      const running = done ? null : sentTurn(now);
      // The text on this screen, this chat's own (the lane's chat is not here): its last finished turn, the
      // running turn's message, or after a turn that failed or was stopped, the person's last message.
      const messages = !withText ? [] : done ? done.messages : running ? sentMessageText(now, running) : lastUserMessage(now);
      if (withText && !messages.length) return later(ROUTED_FALLBACK_MS);
      void askRouted({
        instanceId,
        chatId: sessionId,
        turnId: done?.turnId ?? running?.turnId ?? "routed",
        phase: "routed",
        messages,
        device: sponsoredDevice(),
        format: "above_prompt",
        surface: "desktop",
        renderer: "web1",
      })
        .then((answer): CloudSponsoredAdAnswer | null => answer, () => null)
        .then((answer) => {
          if (!live) return;
          // Failed before the server answered: a minute, nothing kept.
          if (!answer) return later(ROUTED_FALLBACK_MS);
          // Owed: ask again at once, now with the chat's text, once the card could take the place.
          if (answer.reason === "needs_text") {
            if (withText) return later(ROUTED_FALLBACK_MS);
            const owedSince = routedOwedSince.get(sessionId) ?? Date.now();
            if (!routedOwedSince.has(sessionId)) {
              routedOwedSince.set(sessionId, owedSince);
              if (routedOwedSince.size > ANSWER_CACHE_LIMIT) routedOwedSince.delete(routedOwedSince.keys().next().value as string);
            }
            const owedLong = Date.now() - owedSince >= ROUTED_OWED_TAKES_MS;
            return mayTake(owedLong) ? send(true, owedLong) : later(ROUTED_FALLBACK_MS);
          }
          // A newer card replaces the one showing; no answer leaves it as it is.
          const { ad, key, routed } = answer;
          const got = ad && key && routed && isGravityUrl(ad.clickUrl) ? { key, ad, routed, proved: answer.proved === true, receivedAt: Date.now(), takes } : null;
          if (got) setCard(got);
          // The owed card came, or none is owed now.
          routedOwedSince.delete(sessionId);
          // A new chat's computer may still be saving its copy: a minute, a few times, and on while the chat's
          // first turn runs and a little after it (`inFirstTurn`), before the long wait. The server still decides.
          const tries = answer.reason === "not_cloud" ? (routedNotCloud.get(sessionId) ?? 0) + 1 : 0;
          if (tries > 0) routedNotCloud.set(sessionId, tries);
          else routedNotCloud.delete(sessionId);
          if (routedNotCloud.size > ANSWER_CACHE_LIMIT) routedNotCloud.delete(routedNotCloud.keys().next().value as string);
          const soonAgain = tries > 0 && (tries <= ROUTED_NOT_CLOUD_TRIES || inFirstTurn(askRef.current.events, Date.now()));
          // The server's own wait (the gap after a card, a slot too soon, the day's limit until midnight) holds
          // even if this slot starts again meanwhile.
          const stop = !soonAgain && answer.reason != null && TIMED_STOPS.has(answer.reason);
          const wait = stop ? ROUTED_STOP_MS : soonAgain ? ROUTED_NOT_CLOUD_MS : Math.max(answer.retryInMs ?? 0, got ? askRef.current.gapMs : 0);
          if (wait > 0) routedNextAt.set(sessionId, Date.now() + wait);
          if (routedNextAt.size > ANSWER_CACHE_LIMIT) routedNextAt.delete(routedNextAt.keys().next().value as string);
          if (stop) return;
          later(soonAgain ? ROUTED_NOT_CLOUD_MS : Math.max(ROUTED_FALLBACK_MS, answer.retryInMs ?? 0, got ? askRef.current.gapMs : 0));
        });
    }
    later(ROUTED_SETTLE_MS);
    return () => {
      live = false;
      if (timer != null) window.clearTimeout(timer);
      cancelInput?.();
    };
  }, [visible, dock, finishedId, sessionId, instanceId, activeMs, slotId]);

  // The lane's ad window from this card ended: its label is no longer true.
  const receivedAt = card?.receivedAt ?? null;
  useEffect(() => {
    if (receivedAt == null) return;
    const timer = window.setTimeout(() => setCard((current) => (current?.receivedAt === receivedAt ? null : current)), Math.max(0, receivedAt + windowMs - Date.now()));
    return () => window.clearTimeout(timer);
  }, [receivedAt, windowMs]);

  const hiddenKey = card ? `${card.routed.chatId}:${card.key}` : null;
  const showing = card !== null && visible && dock !== null && hiddenKey !== null && !hiddenTurns.has(hiddenKey);
  const takes = card?.takes === true;
  // Tried again whenever the place changes hands: a card that found it taken shows once the other lets go.
  const [replaceTick, setReplaceTick] = useState(0);
  useEffect(() => {
    if (!showing) {
      releaseSponsoredPlace(slotId);
      return;
    }
    const hold = routedHold(takes);
    if (holdSponsoredPlace(slotId, hold)) return;
    // Held by a chat's own card: tried again once that card was on screen long enough to give way.
    const inMs = sponsoredPlaceReplaceableIn(hold.replacesAfterMs);
    if (inMs == null) return;
    const timer = window.setTimeout(() => setReplaceTick((tick) => tick + 1), inMs + 50);
    return () => window.clearTimeout(timer);
  }, [showing, takes, slotId, holder, replaceTick]);
  useEffect(() => () => releaseSponsoredPlace(slotId), [slotId]);
  // Another card took the place from a shown one: that one is done (its proof counted with its answer). One this
  // slot let go itself (the pane hidden, the window behind) is kept, to show again when it comes back.
  const holds = holder === slotId;
  const wasHeld = useRef(false);
  useEffect(() => {
    if (holds) wasHeld.current = true;
    else if (wasHeld.current) {
      wasHeld.current = false;
      if (holder !== null) setCard(null);
    }
  }, [holds, holder]);

  if (!holds || !showing || !card || !dock) return null;
  const hide = () => {
    hiddenTurns.add(`${card.routed.chatId}:${card.key}`);
    setCard(null);
    void window.ade?.cloud?.sponsoredHide?.({ chatId: card.routed.chatId, turnId: card.key }).catch(() => undefined);
  };
  const gravityAd = card.ad.gravity;
  // The line naming the lane only when the card's request counted for it (`proved`): otherwise it is not true.
  const label = card.proved ? cloudRoutedCardLabel(card.routed.laneName ? laneDisplayName({ name: card.routed.laneName }) : null) : null;
  return createPortal(
    <div className="ade-sponsored-routed">
      {label ? <p className="ade-sponsored-routed-label">{label}</p> : null}
      {gravityAd && isGravityUrl(gravityAd.clickUrl)
        ? <SponsoredGravityCard ad={gravityAd} place="bottom_page" brand={card.ad.brand} onHide={hide} />
        : <SponsoredDockCard ad={card.ad} test={test} onHide={hide} />}
    </div>,
    dock,
  );
}

const GRAVITY_PLACE: Record<Exclude<CloudSponsoredFormat, "inline">, SponsoredGravityPlace> = {
  below_reply: "below_response",
  above_prompt: "bottom_page",
};

/** Where each format shows, as the one-time question says it. */
const FORMAT_PLACE: Record<CloudSponsoredFormat, string> = {
  below_reply: "one sponsored card under a finished reply",
  above_prompt: "one sponsored card above the prompt box after a finished reply",
  inline: "one sponsored line at the end of a finished reply",
};

/**
 * The one-time question, or, where cards start on (`startsOn`), the notice
 * that they are on with Turn off beside it: a title and one line on what the
 * cards pay for, then what shows, what a no costs (while the server's
 * `smallNeedsCards` rule is on, Free's Small computers then use credits) and
 * what Gravity gets. The question's two answers look the same: a yes there is
 * consent, so it is never the louder button.
 */
function SponsoredConsentCard({ smallNeedsCards, confirmYes, format, notice, onDismiss }: {
  smallNeedsCards: boolean;
  confirmYes: boolean;
  format: CloudSponsoredFormat;
  notice: boolean;
  onDismiss: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const answer = (consent: CloudSponsoredConsent) => {
    setBusy(true);
    void (consent === "granted" ? turnOnSponsoredCards(confirmYes) : setCloudSponsoredConsent(consent))
      .catch((error: unknown) => showCloudAdsAnswerFailure(error, "Couldn't save your answer"))
      .finally(() => setBusy(false));
  };
  const title = notice ? "Sponsored cards are on" : smallNeedsCards ? "Keep Small computers free" : "Free cloud chats are ad-supported";
  const lead = smallNeedsCards
    ? notice ? "They keep your Small cloud computers free." : `Sponsored cards pay for Small computers on ${BRAND.CLOUD_NAME} Free.`
    : `Sponsored cards help keep ${BRAND.CLOUD_NAME} free.`;
  const no = notice ? "Turn off" : "No thanks";
  return (
    <section className="ade-sponsored ade-sponsored--consent" aria-label={`Sponsored cards on ${BRAND.CLOUD_NAME} Free`}>
      <span className="ade-sponsored-consent-icon" aria-hidden><Megaphone size={16} weight="duotone" /></span>
      <div className="ade-sponsored-consent-body">
        <p className="ade-sponsored-title">{title}</p>
        <p className="ade-sponsored-lead">{lead}</p>
        <ul className="ade-sponsored-facts">
          <li><Eye size={14} aria-hidden /><span>You'll see {FORMAT_PLACE[format]}, and an agent may suggest a sponsored tool.</span></li>
          <li>
            <Coins size={14} aria-hidden />
            <span>
              {smallNeedsCards ? `${notice ? "Turn them off" : "Say no"} and Small computers use your credits, half a credit for each hour awake. ` : null}
              You can change this any time in {`Settings\u00a0›\u00a0${BRAND.NAME}\u00a0Cloud`}.
            </span>
          </li>
          <li data-fine=""><ShareNetwork size={14} aria-hidden /><span>{SPONSORED_SENDS}</span></li>
        </ul>
        <div className="ade-sponsored-actions">
          {notice ? (
            <Button size="sm" casing="sentence" variant="primary" disabled={busy} onClick={onDismiss}>
              Got it
            </Button>
          ) : (
            <Button size="sm" casing="sentence" variant="outline" disabled={busy} onClick={() => answer("granted")}>
              Show sponsored cards
            </Button>
          )}
          <Button size="sm" casing="sentence" variant="outline" disabled={busy} onClick={() => answer("declined")}>
            {smallNeedsCards ? `${no}, use my credits` : no}
          </Button>
          <button type="button" className="ade-sponsored-link" onClick={() => openExternalUrl("https://ade-app.dev/privacy#sponsored")}>
            How it works
            <ArrowUpRight size={11} weight="bold" aria-hidden />
          </button>
        </div>
      </div>
    </section>
  );
}

/**
 * Pricing v3's ads notice, once per account under the first finished reply in
 * a chat that ads can show in. Where ads start on: "Keep ads" (primary) or
 * "Turn off ads"; elsewhere "Turn on ads" or "No thanks", the same weight (a
 * yes is consent). Each answer saves `noticeSeen` on the account; off is one
 * click with no dialog. Words: `CLOUD_ADS_WORDS`, `cloudAdsSentence`.
 *
 * A consent card in the reply slot, drawn like the Free plan's question
 * (`SponsoredConsentCard`) and the ad cards it sits among, not a status
 * notice: a refused answer is a toast (`showCloudAdsAnswerFailure`).
 */
function CloudAdsNoticeCard({ view, account }: { view: CloudAdsView; account: Pick<CloudAccountState, "sponsored" | "sponsoredCards"> }) {
  const [busy, setBusy] = useState(false);
  // Where ads start on the notice tells (Keep ads / Turn off ads); elsewhere it asks. Its words say ads
  // are on only while they are (`cloudAdsSaysOn`).
  const startsOn = view.startsOn;
  const saysOn = cloudAdsSaysOn(view);
  const run = (answer: () => Promise<void>) => {
    setBusy(true);
    void answer()
      .catch((error: unknown) => showCloudAdsAnswerFailure(error, "Couldn't save your answer"))
      .finally(() => setBusy(false));
  };
  return (
    <section className="ade-sponsored ade-sponsored--consent" aria-label={`Ads in ${BRAND.CLOUD_NAME}`}>
      <span className="ade-sponsored-consent-icon" aria-hidden><Megaphone size={16} weight="duotone" /></span>
      <div className="ade-sponsored-consent-body">
        <p className="ade-sponsored-title">{cloudAdsSentence(view, saysOn ? "on" : "ask")}</p>
        <ul className="ade-sponsored-facts">
          <li><Eye size={14} aria-hidden /><span>{cloudAdsFineLine(account)}</span></li>
          <li data-fine=""><ShareNetwork size={14} aria-hidden /><span>{CLOUD_ADS_WORDS.sends}</span></li>
        </ul>
        <div className="ade-sponsored-actions">
          {startsOn ? (
            <>
              <Button size="sm" casing="sentence" variant="primary" disabled={busy} onClick={() => run(() => keepCloudAds(account))}>
                {saysOn ? CLOUD_ADS_WORDS.keep : CLOUD_ADS_WORDS.turnOn}
              </Button>
              <Button size="sm" casing="sentence" variant="outline" disabled={busy} onClick={() => run(() => setCloudAdsOn(false, account))}>
                {CLOUD_ADS_WORDS.turnOff}
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" casing="sentence" variant="outline" disabled={busy} onClick={() => run(() => setCloudAdsOn(true, account))}>
                {CLOUD_ADS_WORDS.turnOn}
              </Button>
              <Button size="sm" casing="sentence" variant="outline" disabled={busy} onClick={() => run(() => setCloudAdsOn(false, account))}>
                {CLOUD_ADS_WORDS.noThanks}
              </Button>
            </>
          )}
          <button type="button" className="ade-sponsored-link" onClick={() => openExternalUrl("https://ade-app.dev/privacy#sponsored")}>
            {CLOUD_ADS_WORDS.howItWorks}
            <ArrowUpRight size={11} weight="bold" aria-hidden />
          </button>
        </div>
      </div>
    </section>
  );
}

/** What Gravity gets, as the question, the notice and Settings say it. */
const SPONSORED_SENDS =
  `To pick them, ${BRAND.NAME} sends Gravity, our ad partner, your last message and the reply (or the agent's search), your IP address, your device type and a hashed copy of your account email. Sponsored cards are for people 18 or older.`;

/**
 * Turns sponsored cards on, from the question or Settings. When the server
 * says a yes needs a second confirm (`confirmYes`: the person opted out in the
 * US, or their browser's Global Privacy Control did), it asks once more first.
 */
export async function turnOnSponsoredCards(confirmYes: boolean): Promise<void> {
  // The yes belongs to the account signed in when it was asked, not one signed in while the confirm was open.
  const since = cloudAccountGeneration();
  if (confirmYes) {
    const ok = await confirmDialog({
      title: "Turn on sponsored cards?",
      message: `${SPONSORED_SENDS} You can turn them off any time in Settings\u00a0›\u00a0${BRAND.NAME}\u00a0Cloud.`,
      confirmLabel: "Turn on",
      cancelLabel: "Keep them off",
      icon: <Megaphone size={18} weight="duotone" />,
    });
    if (!ok) return;
  }
  await setCloudSponsoredConsent("granted", confirmYes, since);
}

type SponsoredCardProps = { ad: CloudSponsoredAd; test: boolean; onHide: () => void };

/**
 * Gravity's view link and viewability links, as Gravity's own renderer sends
 * them: once half of the card is on screen in a visible window, the view link
 * and `ev=measured`; after a full second of that, `ev=viewable`. Each once per
 * card. Returns the card's opener.
 */
function useSponsoredView(ref: React.RefObject<HTMLElement | null>, ad: CloudSponsoredAd): () => void {
  const visible = useDocumentVisible();
  const halfOnScreen = useOnScreen(ref, 0.5, true);
  useEffect(() => {
    const impUrl = ad.impUrl;
    if (!halfOnScreen || !visible || !impUrl) return;
    sendSponsoredLink(ad.id, impUrl);
    sendSponsoredLink(`${ad.id} measured`, sponsoredViewabilityUrl(impUrl, "measured"));
    if (viewedAds.has(`${ad.id} viewable`)) return;
    // Scrolled away, or the window hidden, before the second is up: no viewable link yet.
    const timer = window.setTimeout(() => sendSponsoredLink(`${ad.id} viewable`, sponsoredViewabilityUrl(impUrl, "viewable")), SPONSORED_VIEWABLE_MS);
    return () => window.clearTimeout(timer);
  }, [halfOnScreen, visible, ad.id, ad.impUrl]);
  return () => {
    if (isGravityUrl(ad.clickUrl)) openExternalUrl(ad.clickUrl);
  };
}

const sponsoredLabel = (test: boolean, ad: CloudSponsoredAd) => (test || ad.test ? "Sponsored · test" : "Sponsored");

function SponsoredHide({ onHide, label }: { onHide: () => void; label: string }) {
  return (
    <button type="button" className="ade-sponsored-hide" aria-label={label} title="Hide" onClick={onHide}>
      <X size={12} weight="bold" />
    </button>
  );
}

/** One linked sentence at the end of the reply: the ad's text, marked Sponsored. */
function SponsoredInlineLine({ ad, test, onHide }: SponsoredCardProps) {
  const lineRef = useRef<HTMLParagraphElement | null>(null);
  const open = useSponsoredView(lineRef, ad);
  return (
    <p ref={lineRef} className="ade-sponsored-inline" aria-label={`Sponsored: ${ad.brand}`}>
      <span className="ade-sponsored-inline-tag">{sponsoredLabel(test, ad)} · {ad.brand}</span>
      {/* A link, not a button: a button never breaks across lines, so a long ad would drop to a row of its own. */}
      <a
        href={ad.clickUrl}
        className="ade-sponsored-inline-link"
        onClick={(event) => {
          event.preventDefault();
          open();
        }}
      >
        {ad.text}
        <ArrowUpRight size={11} weight="bold" aria-hidden />
      </a>
      <SponsoredHide onHide={onHide} label="Hide this sponsored line" />
    </p>
  );
}

/**
 * A card's top row: who, that it's sponsored, and on the right its call to
 * action and the hide button, so the ad's text below gets the card's width.
 */
function SponsoredCardHead({ ad, test, open, onHide }: SponsoredCardProps & { open: () => void }) {
  return (
    <div className="ade-sponsored-head">
      <span className="ade-sponsored-mark" aria-hidden>{ad.brand.slice(0, 1).toUpperCase()}</span>
      <span className="ade-sponsored-brand">{ad.brand}</span>
      <span className="ade-sponsored-label">{sponsoredLabel(test, ad)}</span>
      <button type="button" className="ade-sponsored-cta" onClick={open}>
        {ad.cta ?? "Learn more"}
        <ArrowUpRight size={12} weight="bold" aria-hidden />
      </button>
      <SponsoredHide onHide={onHide} label="Hide this card" />
    </div>
  );
}

/** The card docked above the prompt box (the latest reply's): the ad as one line that wraps, never cut off. */
function SponsoredDockCard({ ad, test, onHide }: SponsoredCardProps) {
  const cardRef = useRef<HTMLElement | null>(null);
  const open = useSponsoredView(cardRef, ad);
  return (
    <section ref={cardRef} className="ade-sponsored ade-sponsored--dock" aria-label={`Sponsored: ${ad.brand}`}>
      <SponsoredCardHead ad={ad} test={test} open={open} onHide={onHide} />
      <button type="button" className="ade-sponsored-dock-line" onClick={open}>
        <span className="ade-sponsored-dock-title">{ad.title}</span>
        {ad.text ? <span className="ade-sponsored-dock-text"> — {ad.text}</span> : null}
      </button>
    </section>
  );
}

function SponsoredAdCard({ ad, test, onHide }: SponsoredCardProps) {
  const cardRef = useRef<HTMLElement | null>(null);
  const open = useSponsoredView(cardRef, ad);
  return (
    <section ref={cardRef} className="ade-sponsored" aria-label={`Sponsored: ${ad.brand}`}>
      <SponsoredCardHead ad={ad} test={test} open={open} onHide={onHide} />
      <button type="button" className="ade-sponsored-title ade-sponsored-open" onClick={open}>
        {ad.title}
      </button>
      <p className="ade-sponsored-text">{ad.text}</p>
    </section>
  );
}
