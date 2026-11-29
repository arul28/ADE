import { useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, Coins, Eye, Megaphone, ShareNetwork, X } from "@phosphor-icons/react";
import type { AgentChatEventEnvelope } from "../../../../shared/types";
import { isGravityUrl, type CloudAccountState, type CloudSponsoredAd, type CloudSponsoredAdAnswer, type CloudSponsoredConsent, type CloudSponsoredFormat } from "../../../../shared/adeCloud";
import { CLOUD_ADS_WORDS, cloudAdsSaysOn, cloudAdsSentence, cloudAdsViewOf, type CloudAdsView } from "../../../../shared/cloudAdPriceWords";
import { cloudAccountGeneration, cloudAccountNow, noteSponsoredNoticeShown, refreshCloudAccount, setCloudSponsoredConsent, useCloudAccount } from "../../../state/cloudAccountStore";
import { confirmDialog } from "../../ui/dialog";
import { openExternalUrl } from "../../../lib/openExternal";
import { Button } from "../../ui/Button";
import { keepCloudAds, setCloudAdsOn, showCloudAdsAnswerFailure } from "./cloudAdsAnswer";
import { holdSponsoredPlace, releaseSponsoredPlace, useOnScreen, useSponsoredPlaceHolder } from "./sponsoredOnScreen";
import { SponsoredGravityCard, preloadGravityRenderer, type SponsoredGravityPlace } from "./SponsoredGravityCard";
import { SponsoredOutletsContext, useSponsoredOutlet } from "./sponsoredOutlets";
import { SPONSORED_TURN_FRESH_MS, lastFinishedTurn, sentMessage, sentMessageText, sponsoredDevice, type SponsoredTurn } from "./sponsoredTurn";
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
 * twice per person's message under one key (`messageCardKey`):
 * - when the message is sent (`phase: "send"`), in parallel with the model,
 *   while the window and pane are visible and the end of the chat (the dock:
 *   the pane) is on screen. Gravity is asked then; the card is held.
 * - when its turn finished well, while the card's place is on screen, as
 *   before: the ad price proof and the notice, then the held card (the
 *   server's kept answer, with no second request), or a new ask for a
 *   message nobody asked for at its send.
 * A message sent mid-turn is its own ask; the reply shows the newest filled
 * card of its messages (`turnCardKey`). A failed or stopped turn shows none.
 * Gravity's view link goes once half of the card is on screen, so a held
 * card never shown sends none. Nothing here rewards a view or a click.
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
 * only for a DAEX Free Models chat, or under Pricing v3 a chat holding the
 * cloud iPhone.
 */

const ANSWER_CACHE_LIMIT = 50;
const NOT_CLOUD_RETRY_MS = 12_000;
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
 * The cards asked for when a person's message was sent (`phase: "send"`), by
 * `${sessionId}:${message key}`: null while the ask runs, then its answer.
 * Held for the reply's end, where the newest filled one of the turn's
 * messages shows (`turnCardKey`). One never shown sends no view link.
 */
const sentAsks = new Map<string, CloudSponsoredAdAnswer | null>();
const sentAskListeners = new Set<() => void>();
let sentAskVersion = 0;

function noteSentAsk(key: string, answer: CloudSponsoredAdAnswer | null): void {
  sentAsks.delete(key);
  sentAsks.set(key, answer);
  if (sentAsks.size > ANSWER_CACHE_LIMIT) sentAsks.delete(sentAsks.keys().next().value as string);
  sentAskVersion += 1;
  for (const listener of sentAskListeners) listener();
}

function subscribeSentAsks(listener: () => void): () => void {
  sentAskListeners.add(listener);
  return () => sentAskListeners.delete(listener);
}

/** Redraws when a card asked for at a send comes in. */
function useSentAskVersion(): number {
  return useSyncExternalStore(subscribeSentAsks, () => sentAskVersion, () => 0);
}

/**
 * The key a finished turn's card is asked and shown under: the newest of its
 * messages whose card, asked when it was sent, filled; else its newest
 * message's (asked then or not, the same on every screen); else, with no
 * message id at all, the finished turn's own id, as older apps ask. Null
 * while a card asked for one of its messages is still on its way: the first
 * card shown is the one that stays.
 */
function turnCardKey(sessionId: string, turn: SponsoredTurn): string | null {
  const held = turn.messageKeys.map((key) => ({ key, answer: sentAsks.get(`${sessionId}:${key}`) }));
  if (held.some((entry) => entry.answer === null)) return null;
  const filled = held.filter((entry) => entry.answer?.ad && isGravityUrl(entry.answer.ad.clickUrl)).pop();
  return filled?.key ?? turn.messageKeys[turn.messageKeys.length - 1] ?? turn.turnId;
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
};

export function SponsoredReplySlot({ instanceId, sessionId, events, turnActive, paneVisible, freeModelChat = false, phoneId = null }: SponsoredReplySlotProps) {
  const account = useCloudAccount(Boolean((instanceId || freeModelChat || phoneId) && sessionId));
  const sponsored = account?.sponsored;
  // The Free plan's cards on this ADE Cloud computer: the Index still hears that someone watches it.
  const cloudCardsOn = Boolean(instanceId && sponsored?.ads && sponsored.consent !== "declined");
  if (!sessionId) return null;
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
}: Omit<SponsoredReplySlotProps, "instanceId" | "sessionId" | "freeModelChat"> & {
  /** The account has Pricing v3: no old question or notice, only `adsNotice`. */
  pricingV3?: boolean;
  /** Pricing v3, before the account saw the ads notice: the notice shows under the reply instead of the old question. */
  adsNotice?: { view: CloudAdsView; account: Pick<CloudAccountState, "sponsored"> } | null;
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
  // The scan runs only between turns; while one streams there is no card.
  const turn = useMemo(() => (turnActive ? null : lastFinishedTurn(events, { pausedRecovery })), [events, turnActive, pausedRecovery]);
  const fresh = turn != null && Date.now() - turn.finishedAt < SPONSORED_TURN_FRESH_MS;
  // The card's key: a message's, asked for when it was sent (`turnCardKey`); held back while that ask runs.
  // A few map reads, each render: the held asks redraw this through their version.
  useSentAskVersion();
  const cardKey = turn ? turnCardKey(sessionId, turn) : null;
  const turnKey = cardKey ? `${sessionId}:${cardKey}` : null;
  // The person's message of the turn running now: its card is asked for at once, in parallel with the
  // model. Looked for only while that ask may go (a yes, the window and pane visible, no notice due).
  const mayAskAtSend = turnActive && consent === "granted" && visible && !(noticeDelivers && noticeDue);
  const sent = useMemo(() => (mayAskAtSend ? sentMessage(events) : null), [events, mayAskAtSend]);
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
    if (wantedPlace !== "inline" || target || !turnKey || belowReplyTurns.has(turnKey) || inlineHostSeen.has(turnKey)) return;
    const timer = window.setTimeout(() => {
      belowReplyTurns.add(turnKey);
      if (belowReplyTurns.size > ANSWER_CACHE_LIMIT) belowReplyTurns.delete(belowReplyTurns.values().next().value as string);
      setNoInlineHost(turnKey);
    }, INLINE_HOST_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [wantedPlace, target, turnKey]);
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
  const onScreen = useOnScreen(regionRef, 0, wanted);
  const targetOnScreen = useOnScreen(targetRef, 0, wanted && place === "inline");
  const seen = place === "dock" ? wanted : place === "inline" ? targetOnScreen : onScreen;

  // Someone is watching this computer's chat: the Index may answer its agents.
  // Shown only until a no (see `SponsoredReplySlot`), so it reports while unanswered too (`useSponsoredViewer`).
  useSponsoredViewer(viewerInstanceId, visible);

  // One sponsored card on screen in the whole window. A pane whose place
  // another card holds doesn't even ask: its card could never show.
  const slotId = useId();
  const holder = useSponsoredPlaceHolder();
  const placeFree = holder === null || holder === slotId;

  // The card asked for when the person's message is sent, kept for the reply's end. The same gate as
  // the ask there, but for the reply: the answer is yes, the window and pane are visible, the chat's
  // card place is on screen (the end of the chat, where the reply comes; the dock while the pane is),
  // and no other card holds the window's one place. Never where the server delivers the notice at the
  // reply's end. It proves nothing (the proof stays with the ask at the reply's end).
  const sendFormat: CloudSponsoredFormat = !outlets || format === "below_reply" ? "below_reply" : format;
  const sentKey = sent ? `${sessionId}:${sent.key}` : null;
  const sentRef = useRef({ sent, events });
  sentRef.current = { sent, events };
  // Asked once per message (`sentAsks`, read again on each of its answers through `useSentAskVersion`).
  const askAtSend = sentKey !== null && !sentAsks.has(sentKey);
  const sendOnScreen = useOnScreen(regionRef, 0, askAtSend && sendFormat !== "above_prompt");
  const sendSeen = sendFormat === "above_prompt" ? askAtSend : sendOnScreen;
  useEffect(() => {
    const { sent, events: sentEvents } = sentRef.current;
    if (!askAtSend || !sendSeen || !placeFree || !sent || !sentKey) return;
    const key = sentKey;
    if (sentAsks.has(key)) return;
    const askAd = window.ade?.cloud?.sponsoredAd;
    if (!askAd) return;
    noteAsked(key, sendFormat);
    noteSentAsk(key, null);
    void askAd({
      instanceId,
      ...(phoneId ? { phoneId } : {}),
      chatId: sessionId,
      turnId: sent.key,
      phase: "send",
      messages: sentMessageText(sentEvents, sent),
      device: sponsoredDevice(),
      format: askedFormats.get(key) ?? sendFormat,
      surface: "desktop",
      renderer: "web1",
    })
      .catch((): CloudSponsoredAdAnswer => ({ ad: null, reason: "unavailable" }))
      .then((answer) => {
        noteSentAsk(key, answer);
        // A free-model chat's card request starts the account's no-ads meter over on the server:
        // read the account again so a slowed or paused note goes at once.
        if (pausedRecovery && cloudAccountNow()?.freeModels?.throttle) refreshCloudAccount();
      });
  }, [askAtSend, sendSeen, placeFree, sentKey, sessionId, instanceId, phoneId, sendFormat, pausedRecovery]);

  // The card renderer's code loads once a chat that can show a card is open, not when the first card comes.
  useEffect(() => {
    if (consent === "granted" && format !== "inline") preloadGravityRenderer();
  }, [consent, format]);

  const [ad, setAd] = useState<{ key: string; turnId: string; format: CloudSponsoredFormat; ad: CloudSponsoredAd } | null>(null);
  // The reply that delivered the notice (module-wide, for every pane); this state only redraws on it.
  const [, setDeliveredOn] = useState<string | null>(null);
  // A chat's first reply can be asked about before its computer saved the
  // chat's copy (`not_cloud`): one more ask a little later, never more.
  const [askAgain, setAskAgain] = useState<string | null>(null);
  useEffect(() => {
    if (consent !== "granted" || notice !== undefined || !wanted || !seen || !targetReady || !placeFree || !turn || !turnKey) return;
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
    noteAsked(turnKey, shownFormat);
    const askedFormat = askedFormats.get(turnKey) ?? shownFormat;
    const input = {
      instanceId,
      ...(phoneId ? { phoneId } : {}),
      chatId: sessionId,
      // The card's key: one asked for when its message was sent is answered from the server's kept card.
      turnId: cardKey ?? turn.turnId,
      messages: turn.messages,
      device: sponsoredDevice(),
      format: askedFormat,
      surface: "desktop" as const,
      renderer: "web1" as const,
    };
    // Asked at the reply's end as before, card held or not: this ask is the reply's ad price proof
    // and delivers the notice; for a held card it reads the kept answer, with no request to Gravity.
    const pending = askOnce(turnKey, () => askAd(input));
    // A card held since the send shows at once: no wait for that ask.
    const held = sentAsks.get(turnKey)?.ad;
    if (held && isGravityUrl(held.clickUrl)) setAd({ key: turnKey, turnId: input.turnId, format: askedFormat, ad: held });
    void pending
      .then((answer) => {
        // A free-model chat's ad request resets the account's no-ads meter on the server:
        // read the account again so a slowed or paused note goes at once, not at the next refresh.
        if (pausedRecovery && cloudAccountNow()?.freeModels?.throttle) refreshCloudAccount();
        // The notice was delivered (or may have been, for a lost answer): read `noticeDue` again, so the
        // next reply asks for an ad.
        if (delivering) refreshCloudAccount();
        if (!live) return;
        if (answer.ad && isGravityUrl(answer.ad.clickUrl)) setAd({ key: turnKey, turnId: input.turnId, format: askedFormat, ad: answer.ad });
        else if (answer.reason === "not_cloud" && askAgain !== turnKey) {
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
  }, [consent, notice, wanted, seen, targetReady, placeFree, turn, turnKey, cardKey, ad?.key, instanceId, phoneId, sessionId, askAgain, shownFormat, pausedRecovery, noticeDelivers, noticeDue]);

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
  let showing: "consent" | "ad" | null = null;
  // The question and the notice are always under the reply.
  if (wanted && onScreen && (asking || noticeShowing)) showing = "consent";
  else if (wanted && seen && adShown && targetReady) showing = "ad";
  // The docked card stays while the next reply runs, and gives way to that reply's own.
  else if (place === "dock" && turnActive && target && visible && ad && ad.format === "above_prompt" && ad.key === lastTurnKey && !hiddenTurns.has(ad.key)) showing = "ad";

  useEffect(() => {
    if (showing) holdSponsoredPlace(slotId);
    else releaseSponsoredPlace(slotId);
  }, [showing, slotId, holder]);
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
  }

  return (
    <div ref={regionRef} className="w-full max-w-[var(--chat-content-width,52rem)]">
      <div aria-hidden className="h-px w-full" />
      {holds && showing === "consent" && adsNotice ? (
        <CloudAdsNoticeCard view={adsNotice.view} account={adsNotice.account} />
      ) : holds && showing === "consent" ? (
        <SponsoredConsentCard smallNeedsCards={smallNeedsCards} confirmYes={confirmYes} format={shownFormat} notice={noticeShowing} onDismiss={dismissNotice} />
      ) : null}
      {card && place && target ? createPortal(card, target) : card}
    </div>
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
function CloudAdsNoticeCard({ view, account }: { view: CloudAdsView; account: Pick<CloudAccountState, "sponsored"> }) {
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
          <li><Eye size={14} aria-hidden /><span>{CLOUD_ADS_WORDS.fineLine}</span></li>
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
