import GravitySDK
import OSLog
import SwiftUI
import UIKit

// Sponsored cards in an ADE Cloud chat (`docs/features/ade-cloud/README.md`,
// "Sponsored cards and the Index"), the phone's side of the desktop's
// `SponsoredReplySlot.tsx` and `SponsoredPickCard.tsx`. The account server
// decides; these only ask at the right moment and show what comes back
// (`CloudSponsored.swift`).
//
// Only in a chat whose own machine is an ADE Cloud lane computer
// (`WorkChatSessionView.sponsoredInstanceId`). Never in a subagent view, the
// Work list, a notification, a Live Activity, or a chat on the person's own
// machines. Nothing here rewards a view or a click.

// MARK: - Where the slot is on screen

/// A card answered for a format drawn away from the slot under the reply:
/// the dock above the prompt box, or the end of the reply.
struct WorkSponsoredPlacedAd: Equatable {
  let turnKey: String
  let turnId: String
  let ad: CloudSponsoredAd
  let format: CloudSponsoredFormat

  /// Changes whenever another card (or format) is placed.
  var key: String { "\(turnKey)|\(ad.id)|\(format.rawValue)" }
}

/// Where the place under a chat's last reply sits in the transcript, from the
/// transcript's own geometry (`WorkChatTranscriptGeometry`): a hosted cell is
/// not told when its scroll view moves. The slot is the row just above the
/// bottom gutter, so its place follows from the distance to the bottom.
/// Held by the chat as `@State`, so a change redraws only the sponsored views.
///
/// Also the hand-off between the slot (`WorkSponsoredReplySlot`) and the
/// reply's end (`WorkSponsoredInlineOutlet`): the slot publishes an inline
/// card (`placed`) and the reply's row draws it. The dock above the prompt
/// box asks for its own card (`WorkSponsoredDockSlot`): it is always on
/// screen, while the slot's cell may not exist during scrollback.
@MainActor
final class WorkSponsoredSlotModel: ObservableObject {
  /// Some of the slot is on screen: a card may be asked for.
  @Published private(set) var onScreen = false
  /// At least half of the slot (the card) is on screen: its view counts.
  @Published private(set) var halfOnScreen = false
  /// The chat screen is on screen (not covered by a pushed screen or gone).
  @Published private(set) var chatVisible = false
  /// The latest inline card answered for the reply's end.
  @Published private(set) var placed: WorkSponsoredPlacedAd?
  /// The end of the reply the inline line goes at is on screen.
  @Published private(set) var inlineOnScreen = false
  /// At least half of the inline line is on screen: its view counts.
  @Published private(set) var inlineHalfOnScreen = false
  /// What the slot under the reply draws now ("consent", "ad:<id>", or nil).
  /// The chat folds it into that row's revision, so the row is measured
  /// again when a card appears or goes: a cached height kept from before the
  /// card drew the card over the turn's footer and under the prompt box.
  @Published private(set) var shownKey: String?
  /// The ad the inline line at the reply's end draws now, as a key (nil while
  /// none draws). The chat folds it into the reply row's revision: the line can
  /// draw after the answer was placed (once the place is free), and a height
  /// cached before it squeezed the reply's last lines into the line.
  @Published private(set) var inlineShownKey: String?
  /// The slot's own height, as it last drew. Not published: geometry reads it.
  var height: CGFloat = 0
  /// The inline line's height, as it last drew (0 while it isn't drawn).
  var inlineHeight: CGFloat = 0
  /// The transcript row whose reply ends the finished turn, and that turn:
  /// where an inline line goes. Set by the chat as it builds its rows (the
  /// cells of that apply read it, and its geometry pass measures that row);
  /// not published.
  var inlineHost: (rowId: String, turnId: String)?

  func setChatVisible(_ visible: Bool) {
    if chatVisible != visible { chatVisible = visible }
  }

  func setShownKey(_ key: String?) {
    if shownKey != key { shownKey = key }
  }

  func setInlineShownKey(_ key: String?) {
    if inlineShownKey != key { inlineShownKey = key }
  }

  func place(_ next: WorkSponsoredPlacedAd) {
    if placed != next { placed = next }
  }

  #if DEBUG
  /// Fixture screens only: the slot on screen in a visible chat, with no transcript to measure.
  func seedPreviewOnScreen() {
    onScreen = true
    chatVisible = true
  }
  #endif

  /// `distanceFromBottom`: how far the content's end is below the visible
  /// bottom. `tail`: the gutter row under the slot. `visibleHeight`: the
  /// transcript between the header and the composer.
  func update(distanceFromBottom: CGFloat, tail: CGFloat, visibleHeight: CGFloat) {
    let next = Self.visibility(bottom: distanceFromBottom - tail, height: height, visibleHeight: visibleHeight)
    if onScreen != next.onScreen { onScreen = next.onScreen }
    if halfOnScreen != next.half { halfOnScreen = next.half }
  }

  /// The inline line's place: `below` is how far the content's end is below
  /// the line's bottom edge (nil while its row isn't in the transcript).
  func updateInline(distanceFromBottom: CGFloat, below: CGFloat?, visibleHeight: CGFloat) {
    let next = below.map {
      Self.visibility(bottom: distanceFromBottom - $0, height: inlineHeight, visibleHeight: visibleHeight)
    } ?? (onScreen: false, half: false)
    if inlineOnScreen != next.onScreen { inlineOnScreen = next.onScreen }
    if inlineHalfOnScreen != next.half { inlineHalfOnScreen = next.half }
  }

  /// `bottom`: the thing's bottom edge measured from the visible bottom, down positive.
  private static func visibility(bottom: CGFloat, height measured: CGFloat, visibleHeight: CGFloat) -> (onScreen: Bool, half: Bool) {
    let height = max(1, measured)
    let top = bottom - height
    let shown = max(0, min(0, bottom) - max(-visibleHeight, top))
    let onScreen = visibleHeight > 0 && top <= 0 && bottom >= -visibleHeight
    return (onScreen, onScreen && measured > 1 && shown >= height * 0.5)
  }
}

// MARK: - The slot under the last reply

/// Asks for a finished reply's sponsored card in the account's format
/// (`CloudSponsoredState.format`): it draws a card under the reply itself, or
/// hands an inline one to the reply's end (`WorkSponsoredSlotModel.placed`).
/// The docked format asks from the dock (`WorkSponsoredDockSlot`). Where the
/// chat has no such place (a sign-in card stands in for the prompt box, no
/// reply row to end), the card shows under the reply. The one-time question
/// is always asked here.
/// Asks only while the app is in front, the turn finished well (and in the
/// last day), and the card's place is on screen; once per turn per app run.
/// At most one card in the whole app (`CloudSponsoredStore.holder`).
struct WorkSponsoredReplySlot: View {
  /// The chat's ADE Cloud lane computer (Free-plan cards); nil in an ADE Free Models chat.
  let instanceId: String?
  let sessionId: String
  let turn: CloudSponsoredTurn
  @ObservedObject var slot: WorkSponsoredSlotModel
  /// The prompt box is on screen, so a docked card has its place.
  var dockAvailable = false
  /// The transcript row whose reply ends this turn, so an inline line has its place.
  var inlineHostRowId: String? = nil
  /// Set in an ADE Free Models chat, on any machine, once the person agreed:
  /// the cards follow that state (its format and test flag), the Free plan's
  /// question and notice never show, and the ask names no computer.
  var freeModels: CloudFreeModelsState? = nil
  @ObservedObject private var store = CloudSponsoredStore.shared
  @ObservedObject private var accountStore = AccountCloudStore.shared

  private enum Showing: Equatable {
    /// The one-time question, or (`notice`) the notice that cards are on.
    case consent(notice: Bool)
    case ad(CloudSponsoredAd)
  }

  private var turnKey: String { CloudSponsoredStore.turnKey(chatId: sessionId, turnId: turn.turnId) }
  private var sponsored: CloudSponsoredState? { accountStore.account?.sponsored }
  /// The person said yes to the cards of this chat's kind (Pricing v3: or
  /// this reply's ad request delivers the starts-on notice).
  private var cardsGranted: Bool { freeModels != nil ? freeModels?.granted == true : cloudChatAdsAsk() }
  /// This reply's ad request delivers the starts-on notice (Pricing v3).
  private var deliversNotice: Bool {
    guard freeModels == nil, let ads = pricing?.ads else { return false }
    return ads.serverDeliversNotice && ads.noticeDue == true
  }
  /// Pricing v3 (`CloudPricingState`), from the phone's own read; nil keeps today's Free-plan rules.
  private var pricing: CloudPricingState? { accountStore.account?.pricing }

  /// The format the card is drawn (and asked) in: the account's, or under
  /// the reply when the chat has no place for it.
  private var shownFormat: CloudSponsoredFormat {
    // A turn already asked for stays in the format it was asked in.
    if let asked = store.askedFormats[turnKey] { return asked }
    switch freeModels?.format ?? sponsored?.format ?? .belowReply {
    case .belowReply: return .belowReply
    case .abovePrompt: return dockAvailable ? .abovePrompt : .belowReply
    case .inline: return inlineHostRowId != nil ? .inline : .belowReply
    }
  }

  /// The card's place is on screen: the dock always is while the chat is.
  private var seen: Bool {
    switch shownFormat {
    case .belowReply: return slot.onScreen
    case .abovePrompt: return true
    case .inline: return slot.inlineOnScreen
    }
  }

  private var wanted: Bool {
    if let freeModels {
      guard freeModels.granted else { return false }
    } else {
      guard cloudChatAdsMayShow() else { return false }
    }
    return turn.isFresh() && !store.hiddenTurns.contains(turnKey) && store.appActive && slot.chatVisible
  }

  /// Another sponsored unit (a pick card, another chat's card) holds the one place.
  private var placeTaken: Bool { !store.placeFree(forChat: sessionId) }

  private var showing: Showing? {
    if freeModels != nil {
      // The sheet before the model's first use was the question: only cards show here.
      guard wanted, cardsGranted, shownFormat == .belowReply, slot.onScreen, let ad = store.ads[turnKey] else { return nil }
      return .ad(ad)
    }
    // Pricing v3: the ads notice once for the account (before any ad, on every
    // plan), then the ad. An answer hides it at once, before the account is read again.
    if let pricing {
      guard wanted else { return nil }
      // Where the server delivers the notice, only the reply that delivered it shows it; ads follow.
      if let told = pricing.ads.replyNotice(turnKey: turnKey, deliveryTurn: store.adsNoticeTurn, answeredHere: store.adsNoticeAnswered) {
        return .consent(notice: told)
      }
      if pricing.ads.on, shownFormat == .belowReply, slot.onScreen, let ad = store.ads[turnKey] { return .ad(ad) }
      return nil
    }
    guard wanted, let sponsored else { return nil }
    // Where cards start on, the person is told instead of asked; the notice
    // stays on its reply (after saving it made the answer a yes) until
    // dismissed. Both are always under the reply.
    let notice = store.noticeTurns[turnKey]
    let noticeShowing = notice == nil ? sponsored.toldOn : notice == false && (sponsored.toldOn || sponsored.granted)
    if noticeShowing { return .consent(notice: true) }
    if sponsored.consent == nil, !sponsored.startsOn, notice != true { return .consent(notice: false) }
    // A card shows, and holds the place, only while its spot is on screen.
    if sponsored.granted, shownFormat == .belowReply, slot.onScreen, let ad = store.ads[turnKey] { return .ad(ad) }
    return nil
  }

  var body: some View {
    let showing = showing
    let format = shownFormat
    VStack(alignment: .leading, spacing: 0) {
      if store.holder == sessionId {
        switch showing {
        case .consent(let notice):
          WorkSponsoredConsentCard(
            smallNeedsCards: sponsored?.smallUsesHoursWithoutCards == true, confirmYes: sponsored?.confirmYes == true, format: format,
            words: CloudBalanceWords(accountStore.account), notice: notice,
            adWords: CloudAdPriceWords(accountStore.account),
            onDismiss: { store.dismissNotice(turnKey: turnKey) }
          )
        case .ad(let ad):
          if let gravity = ad.gravity {
            WorkSponsoredGravityCard(ad: ad, gravity: gravity, sessionId: sessionId) {
              store.hide(chatId: sessionId, turnId: turn.turnId)
            }
          } else {
            WorkSponsoredAdCard(ad: ad, test: workSponsoredTest(freeModels: freeModels, account: accountStore), slot: slot) {
              store.hide(chatId: sessionId, turnId: turn.turnId)
            }
          }
        case nil:
          EmptyView()
        }
      }
    }
    .frame(maxWidth: .infinity, minHeight: 1, alignment: .leading)
    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { slot.height = $0 }
    .task(id: "\(turnKey)|\(cardsGranted)|\(wanted)|\(seen)|\(placeTaken)|\(format.rawValue)") { await askIfWanted() }
    .task(id: "\(showing != nil)|\(store.holder ?? "")") {
      if showing != nil { store.hold(sessionId) } else { store.release(sessionId) }
    }
    // The notice, seen (on screen): kept on this reply and saved once as the account's yes.
    .task(id: "\(turnKey)|\(store.holder == sessionId && showing == .consent(notice: true))|\(sponsored?.toldOn == true)|\(slot.onScreen)") {
      // Pricing v3 counts the notice only with an answer (`noticeSeen`), never by being seen.
      guard pricing == nil, store.holder == sessionId, showing == .consent(notice: true), sponsored?.toldOn == true, slot.onScreen else { return }
      store.showNotice(turnKey: turnKey)
      store.noteNoticeShown()
    }
    // The row under the reply is measured again whenever what it draws changes.
    .task(id: Self.shownKey(showing, holds: store.holder == sessionId)) {
      slot.setShownKey(Self.shownKey(showing, holds: store.holder == sessionId))
    }
    // The reply's end draws this turn's inline card.
    .task(id: "\(turnKey)|\(format.rawValue)|\(store.ads[turnKey]?.id ?? "")") {
      guard format == .inline, let ad = store.ads[turnKey] else { return }
      slot.place(WorkSponsoredPlacedAd(turnKey: turnKey, turnId: turn.turnId, ad: ad, format: format))
    }
    .onDisappear { store.release(sessionId) }
    .accessibilityElement(children: .contain)
  }

  private static func shownKey(_ showing: Showing?, holds: Bool) -> String? {
    guard holds, let showing else { return nil }
    switch showing {
    case .consent(let notice): return notice ? "notice" : "consent"
    case .ad(let ad): return "ad:\(ad.id)"
    }
  }

  private func askIfWanted() async {
    // No ask while another sponsored unit holds the one place; the dock asks for its own.
    // The reply that showed the notice asks for no card.
    // The request that delivers the starts-on notice goes from here in any format.
    let delivers = deliversNotice
    guard cardsGranted, wanted, seen, !placeTaken, shownFormat != .abovePrompt || delivers, store.ads[turnKey] == nil,
          store.noticeTurns[turnKey] == nil else { return }
    if delivers { store.noteAdsNoticeTurn(turnKey) }
    await workSponsoredAsk(instanceId: instanceId, sessionId: sessionId, turn: turn, format: delivers ? .belowReply : shownFormat, store: store)
    // The notice went out with this request (or it failed): read the account so the
    // price and the ads that follow it show.
    if delivers, store.adsNoticeTurn == turnKey {
      SyncMenuSafePublisher.shared.service.refreshCloudServerIfStale(force: true)
    }
  }
}

/// One ask per turn (`CloudSponsoredStore.askAd`); a `not_cloud` answer (the
/// computer hadn't saved the chat's copy yet) is asked once more ~12 s later,
/// never more.
@MainActor
private func workSponsoredAsk(instanceId: String?, sessionId: String, turn: CloudSponsoredTurn, format: CloudSponsoredFormat, store: CloudSponsoredStore) async {
  let key = CloudSponsoredStore.turnKey(chatId: sessionId, turnId: turn.turnId)
  store.noteAsked(turnKey: key, format: format)
  // A turn asked before keeps that format: the card is drawn only in the format it was asked in.
  let format = store.askedFormats[key] ?? format
  let ask: @MainActor () async -> CloudSponsoredAdAnswer = {
    guard let client = await SyncMenuSafePublisher.shared.service.cloudServerClient() else { return .unavailable }
    // Apple's tracking prompt, once, before the first card; the card is asked for whatever the answer.
    _ = await CloudSponsoredTracking.askOnce()
    // Pricing v3: name the cloud iPhone this chat holds, so the request is its proof too.
    let phoneId = await cloudHeldPhoneId(sessionId: sessionId)
    do {
      return try await client.sponsoredAd(instanceId: instanceId, phoneId: phoneId, chatId: sessionId, turn: turn, device: .current, format: format)
    } catch {
      cloudSponsoredLog.notice("sponsored ad ask failed error=\(CrashReporting.redactedErrorDescription(error), privacy: .public)")
      return .unavailable
    }
  }
  while !Task.isCancelled {
    let answer = await store.askAd(turnKey: key, ask: ask)
    // In a throttled ADE Free Models chat this ask is the card event that
    // lifts the throttle on the server: read the account again (once per
    // turn, only while throttled) so the chat's notice goes.
    if instanceId == nil, AccountCloudStore.shared.account?.freeModels?.throttle != nil,
       workSponsoredThrottleReads.insert(key).inserted {
      SyncMenuSafePublisher.shared.service.refreshCloudServerIfStale(force: true)
    }
    guard answer.shownAd == nil, answer.reason == "not_cloud" else { return }
    try? await Task.sleep(for: workSponsoredNotCloudRetry)
    guard !Task.isCancelled, store.takeNotCloudRetry(turnKey: key) else { return }
    store.forgetAnswer(turnKey: key)
  }
}

private let workSponsoredNotCloudRetry: Duration = .seconds(12)

/// Turns whose ask already read the account again for a throttle: an answer
/// asked again (scrolled back, no card) doesn't read it again.
@MainActor private var workSponsoredThrottleReads: Set<String> = []

/// Whether a card drawn away from the slot may show now: the store still
/// holds it (an account change clears the store, so another account's card
/// never draws), the account still shows cards in that format and said yes,
/// the app is in front, the chat is on screen, and the person didn't hide
/// that turn's card.
/// In an ADE Free Models chat (`freeModels`) the same rules read that state.
@MainActor
private func workSponsoredPlacedAllowed(_ placed: WorkSponsoredPlacedAd, slot: WorkSponsoredSlotModel, store: CloudSponsoredStore, account: AccountCloudStore, freeModels: CloudFreeModelsState? = nil) -> Bool {
  if let freeModels {
    guard freeModels.granted, freeModels.format == placed.format,
          store.ads[placed.turnKey]?.id == placed.ad.id else { return false }
  } else {
    guard cloudChatAdsOn(), cloudChatAdsFormat() == placed.format,
          store.ads[placed.turnKey]?.id == placed.ad.id else { return false }
  }
  return store.appActive && slot.chatVisible && !store.hiddenTurns.contains(placed.turnKey)
}

/// Gravity's test ads: the ADE Free Models state's flag in their chats, else the Free plan's.
@MainActor
private func workSponsoredTest(freeModels: CloudFreeModelsState?, account: AccountCloudStore) -> Bool {
  freeModels?.test ?? (account.account?.sponsored?.test == true)
}

// MARK: - The dock above the prompt box

/// Directly above the prompt box: the latest finished reply's card, as one
/// row as wide as the prompt box. It asks for that card itself (the dock is
/// on screen whenever the chat is, even scrolled back), stays while the next
/// turn runs, and gives way to that reply's own card, or to nothing when it
/// gets none. Draws nothing (and takes no room) otherwise, and outside ADE
/// Cloud chats.
struct WorkSponsoredDockSlot: View {
  /// The ADE Cloud lane computer of a chat that may show cards; nil elsewhere.
  let instanceId: String?
  let sessionId: String
  /// A turn runs now: the previous reply's card stays.
  let turnActive: Bool
  /// A question, approval or permission waits on the person: no card, not
  /// even the one a running turn keeps from the previous reply.
  var waitingOnPerson = false
  /// The latest finished turn (fresh), or nil while one runs.
  let turn: CloudSponsoredTurn?
  @ObservedObject var slot: WorkSponsoredSlotModel
  /// Set in an ADE Free Models chat that may show cards, on any machine
  /// (`WorkSponsoredReplySlot.freeModels`); `instanceId` is then nil.
  var freeModels: CloudFreeModelsState? = nil
  @ObservedObject private var store = CloudSponsoredStore.shared
  @ObservedObject private var accountStore = AccountCloudStore.shared
  /// The latest finished reply's card, kept while the next turn runs.
  @State private var kept: WorkSponsoredPlacedAd?

  private var placeId: String { CloudSponsoredStore.placeId(sessionId: sessionId, format: .abovePrompt) }
  private var turnKey: String? { turn.map { CloudSponsoredStore.turnKey(chatId: sessionId, turnId: $0.turnId) } }
  private var sponsored: CloudSponsoredState? { accountStore.account?.sponsored }

  /// The account shows docked cards here: its yes, in the docked format.
  private var docked: Bool {
    if let freeModels { return freeModels.granted && freeModels.format == .abovePrompt }
    guard instanceId != nil else { return false }
    return cloudChatAdsOn() && cloudChatAdsFormat() == .abovePrompt
  }

  private var wanted: Bool {
    guard docked, let turn, let turnKey, store.noticeTurns[turnKey] == nil else { return false }
    return turn.isFresh() && !store.hiddenTurns.contains(turnKey) && store.appActive && slot.chatVisible
  }

  private var shown: WorkSponsoredPlacedAd? {
    guard !waitingOnPerson, instanceId != nil || freeModels != nil, let kept, kept.turnId == turn?.turnId || turnActive,
          workSponsoredPlacedAllowed(kept, slot: slot, store: store, account: accountStore, freeModels: freeModels) else { return nil }
    return kept
  }

  var body: some View {
    let shown = shown
    let wanted = wanted
    VStack(spacing: 0) {
      // Drawn at once (the hold below follows): the chat's own units never show together.
      if let shown, store.placeFree(forChat: sessionId) {
        Group {
          if let gravity = shown.ad.gravity {
            WorkSponsoredGravityCard(ad: shown.ad, gravity: gravity, sessionId: sessionId, place: .dock) {
              store.hide(chatId: sessionId, turnId: shown.turnId)
            }
          } else {
            WorkSponsoredDockCard(ad: shown.ad, test: workSponsoredTest(freeModels: freeModels, account: accountStore)) {
              store.hide(chatId: sessionId, turnId: shown.turnId)
            }
          }
        }
        .padding(.bottom, 8)
        .transition(.opacity)
      }
    }
    .frame(maxWidth: .infinity)
    .animation(.easeInOut(duration: 0.18), value: shown?.turnKey)
    .task(id: "\(shown?.turnKey ?? "")|\(store.holder ?? "")") {
      if shown != nil { store.hold(placeId) } else { store.release(placeId) }
    }
    // A newly finished reply replaces the kept card with its own, or with none.
    .task(id: "\(turnKey ?? "")|\(turnKey.flatMap { store.ads[$0]?.id } ?? "")") {
      guard let turn, let turnKey else { return }
      if let ad = store.ads[turnKey], store.shows(turnKey: turnKey, in: .abovePrompt) {
        kept = WorkSponsoredPlacedAd(turnKey: turnKey, turnId: turn.turnId, ad: ad, format: .abovePrompt)
      } else if kept?.turnKey != turnKey {
        kept = nil
      }
    }
    .task(id: "\(turnKey ?? "")|\(wanted)|\(store.placeFree(forChat: sessionId))") {
      guard wanted, let turn, let turnKey, store.placeFree(forChat: sessionId), store.ads[turnKey] == nil else { return }
      await workSponsoredAsk(instanceId: instanceId, sessionId: sessionId, turn: turn, format: .abovePrompt, store: store)
    }
    .onDisappear { store.release(placeId) }
  }
}

// MARK: - The end of the reply

/// At the end of a finished turn's last reply, in the reply's own row: the
/// inline format's one linked sentence, once the slot placed one for this
/// turn. Takes no room otherwise. Not toggled as the reply scrolls in and out
/// (that would change the row's height under the reader); the ask waited for
/// the reply's end to be on screen, and the view counts only once half the
/// line is.
struct WorkSponsoredInlineOutlet: View {
  let sessionId: String
  let turnId: String
  @ObservedObject var slot: WorkSponsoredSlotModel
  /// Set in an ADE Free Models chat (`WorkSponsoredReplySlot.freeModels`).
  var freeModels: CloudFreeModelsState? = nil
  @ObservedObject private var store = CloudSponsoredStore.shared
  @ObservedObject private var accountStore = AccountCloudStore.shared

  private var placeId: String { CloudSponsoredStore.placeId(sessionId: sessionId, format: .inline) }

  private var shown: WorkSponsoredPlacedAd? {
    guard let placed = slot.placed, placed.format == .inline, placed.turnId == turnId,
          placed.turnKey == CloudSponsoredStore.turnKey(chatId: sessionId, turnId: turnId),
          workSponsoredPlacedAllowed(placed, slot: slot, store: store, account: accountStore, freeModels: freeModels) else { return nil }
    return placed
  }

  var body: some View {
    let shown = shown
    let draws = shown != nil && store.placeFree(forChat: sessionId)
    VStack(alignment: .leading, spacing: 0) {
      // Drawn at once, so the row measures with it (the hold below follows).
      if let shown, draws {
        // ADE's own linked sentence, never a card (Gravity's design is a card).
        WorkSponsoredInlineLine(ad: shown.ad, test: workSponsoredTest(freeModels: freeModels, account: accountStore), slot: slot) {
          store.hide(chatId: sessionId, turnId: shown.turnId)
        }
        .padding(.top, 8)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { slot.inlineHeight = $0 }
    .task(id: draws ? shown?.key : nil) { slot.setInlineShownKey(draws ? shown?.key : nil) }
    .task(id: "\(shown?.turnKey ?? "")|\(store.holder ?? "")") {
      if shown != nil { store.hold(placeId) } else { store.release(placeId) }
    }
    .onDisappear { store.release(placeId) }
  }
}

// MARK: - The cards

/// The shared frame: quiet, native, never louder than the reply above it.
/// No accent fill, no motion, no images from outside.
struct WorkSponsoredFrame<Content: View>: View {
  /// More room inside, for the question and the notice.
  var roomy = false
  @ViewBuilder var content: () -> Content

  var body: some View {
    let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
    VStack(alignment: .leading, spacing: 5, content: content)
      .padding(.horizontal, roomy ? 14 : 12)
      .padding(.vertical, roomy ? 13 : 10)
      // As wide as the chat column, so it lines up with the composer below.
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(ADEColor.textPrimary.opacity(0.02), in: shape)
      .overlay(shape.strokeBorder(ADEKit.edge, lineWidth: 0.75))
      .padding(.top, 2)
  }
}

/// The brand's first letter on a small tile: no outside images.
struct WorkSponsoredMonogram: View {
  let name: String
  var size: CGFloat = 16

  var body: some View {
    Text(name.first.map { String($0).uppercased() } ?? "·")
      .font(.system(size: size * 0.62, weight: .semibold))
      .foregroundStyle(ADEColor.textSecondary)
      .frame(width: size, height: size)
      .background(ADEColor.textPrimary.opacity(0.08), in: RoundedRectangle(cornerRadius: size / 4, style: .continuous))
      .accessibilityHidden(true)
  }
}

/// "Sponsored", or "Sponsored · test" for Gravity's test ads.
private func workSponsoredLabel(test: Bool, ad: CloudSponsoredAd) -> String {
  test || ad.test ? "Sponsored · test" : "Sponsored"
}

/// A small outline button ("Learn more", "Open site", "Use it").
struct WorkSponsoredCTA: View {
  let title: String
  var external = false
  /// The smaller size for the cards' head row.
  var compact = false
  /// The card's main answer: filled with the accent.
  var primary = false
  /// As wide as its column (answers stacked on a narrow phone).
  var fill = false
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack(spacing: 4) {
        Text(title)
        if external {
          Image(systemName: "arrow.up.right")
            .font(.system(size: 9, weight: .bold))
            .accessibilityHidden(true)
        }
      }
      .font(.system(size: compact ? 11.5 : 12.5, weight: primary ? .semibold : .medium))
      .foregroundStyle(primary ? Color.white : ADEColor.textSecondary)
      .padding(.horizontal, compact ? 8 : 10)
      .frame(maxWidth: fill ? .infinity : nil, minHeight: compact ? 24 : 28)
      .background(primary ? AnyShapeStyle(ADEColor.accentDeep) : AnyShapeStyle(Color.clear), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(ADEColor.textPrimary.opacity(primary ? 0 : 0.14), lineWidth: 0.75))
      .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
    }
    .buttonStyle(.plain)
  }
}

/// Opens a link outside the app, only when it is Gravity's own.
@MainActor
func workSponsoredOpen(_ value: String?) {
  guard let url = cloudGravityURL(value) else { return }
  UIApplication.shared.open(url)
}

/// The one-time question, under the first finished reply of a Free cloud chat,
/// or, where cards start on (`CloudSponsoredState.startsOn`), the notice that
/// they are on with Turn off beside it: the glyph and title, one line on what
/// the cards pay for, then what shows, what a no costs (while the server's
/// `smallNeedsCards` rule is on, Free's Small computers then use credits) and
/// what Gravity gets. The question's two answers look the same: a yes there
/// is consent, so it is never the louder button.
struct WorkSponsoredConsentCard: View {
  var smallNeedsCards = false
  /// A yes is confirmed a second time (`CloudSponsoredState.confirmYes`).
  var confirmYes = false
  /// Where the cards show, so the question names the place.
  var format: CloudSponsoredFormat = .belowReply
  /// The account's unit.
  var words: CloudBalanceWords = .credits
  /// The notice that cards are on, not the question.
  var notice = false
  /// Pricing v3: the ads notice, on every plan; nil keeps today's Free-plan question.
  var adWords: CloudAdPriceWords? = nil
  /// Got it: the notice goes from this reply.
  var onDismiss: () -> Void = {}
  @State private var busy = false
  @State private var error: String?
  @State private var confirming = false
  /// The account the second confirm was opened for (`AccountCloudStore.generation`).
  @State private var confirmGeneration = 0

  var body: some View {
    WorkSponsoredFrame(roomy: true) {
      HStack(alignment: .center, spacing: 10) {
        Image(systemName: "megaphone.fill")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(ADEColor.accent)
          .frame(width: 30, height: 30)
          .background(ADEColor.accent.opacity(0.14), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 1) {
          Text(title)
            .font(.system(size: 14, weight: .semibold))
            .foregroundStyle(ADEColor.textPrimary)
          if adWords == nil {
            Text(lead)
              .font(.system(size: 12.5))
              .foregroundStyle(ADEColor.textSecondary)
          }
        }
        .fixedSize(horizontal: false, vertical: true)
      }
      VStack(alignment: .leading, spacing: 8) {
        if adWords != nil {
          fact("text.bubble", CloudAdPriceWords.noticeFineLine)
          fact("point.3.connected.trianglepath.dotted", CloudAdPriceWords.dataLine, fine: true)
        } else {
          fact("eye", "You'll see \(format.placeSentence), and an agent may suggest a sponsored tool.")
          fact("creditcard", costLine)
          fact("point.3.connected.trianglepath.dotted", CloudSponsoredState.sends, fine: true)
        }
      }
      .padding(.top, 9)
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 8) {
          answers()
          Spacer(minLength: 8)
          howItWorks
        }
        VStack(alignment: .leading, spacing: 6) {
          HStack(spacing: 8) { answers() }
          howItWorks
        }
        VStack(alignment: .leading, spacing: 6) {
          answers(fill: true)
          howItWorks
        }
      }
      .padding(.top, 10)
      if let error {
        Text(error)
          .font(.system(size: 11.5))
          .foregroundStyle(ADEColor.danger)
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(adWords != nil ? "Ads in \(Brand.cloudName) chats" : "Sponsored cards on \(Brand.cloudName) Free")
    .accessibilityIdentifier(adWords != nil ? "Work.Ads.Notice" : "Work.Sponsored.Consent")
    .alert(adWords != nil ? CloudAdPriceWords.confirmTitle : "Turn on sponsored cards?", isPresented: $confirming) {
      Button(adWords != nil ? CloudAdPriceWords.turnOnAds : "Turn on") { answer(CloudSponsoredState.granted, confirmed: true, since: confirmGeneration) }
      Button(adWords != nil ? CloudAdPriceWords.keepAdsOff : "Keep them off", role: .cancel) {}
    } message: {
      Text(adWords != nil ? CloudAdPriceWords.dataLine : CloudSponsoredState.turnOnConfirm)
    }
  }

  private var title: String {
    if let adWords { return notice ? adWords.noticeTitle : adWords.offer(on: false) }
    return notice ? "Sponsored cards are on" : smallNeedsCards ? "Keep Small computers free" : "Free cloud chats are ad-supported"
  }

  private var lead: String {
    guard smallNeedsCards else { return "Sponsored cards help keep \(Brand.cloudName) free." }
    return notice ? "They keep your Small cloud computers free." : "Sponsored cards pay for Small computers on \(Brand.cloudName) Free."
  }

  /// What a no costs, and where to change it.
  private var costLine: String {
    let change = "You can change this any time in Settings\u{00A0}›\u{00A0}\(Brand.name)\u{00A0}Cloud."
    guard smallNeedsCards else { return change }
    return "\(notice ? "Turn them off" : "Say no") and \(words.smallWithoutCards). \(change)"
  }

  /// One short fact with its glyph; `fine` for the small print.
  private func fact(_ symbol: String, _ text: String, fine: Bool = false) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      Image(systemName: symbol)
        .font(.system(size: fine ? 10.5 : 11.5, weight: .medium))
        .foregroundStyle(ADEColor.textMuted)
        .frame(width: 15)
        .accessibilityHidden(true)
      Text(text)
        .font(.system(size: fine ? 11.5 : 12.5))
        .foregroundStyle(fine ? ADEColor.textMuted : ADEColor.textSecondary)
        .lineSpacing(1.5)
        .fixedSize(horizontal: false, vertical: true)
    }
  }

  @ViewBuilder
  private func answers(fill: Bool = false) -> some View {
    if adWords != nil {
      // Pricing v3: starts on → "Keep ads" (primary) · "Turn off ads"; asked → "Turn on ads" · "No thanks", same weight.
      if notice {
        WorkSponsoredCTA(title: adWords?.noticeKeep ?? CloudAdPriceWords.keepAds, primary: true, fill: fill) { answer(CloudSponsoredState.notice) }
          .disabled(busy)
        WorkSponsoredCTA(title: CloudAdPriceWords.turnOffAds, fill: fill) { answer(CloudSponsoredState.declined) }
          .disabled(busy)
      } else {
        WorkSponsoredCTA(title: CloudAdPriceWords.turnOnAds, fill: fill) {
          if confirmYes {
            confirmGeneration = AccountCloudStore.shared.generation
            confirming = true
          } else {
            answer(CloudSponsoredState.granted)
          }
        }
        .disabled(busy)
        WorkSponsoredCTA(title: CloudAdPriceWords.noThanks, fill: fill) { answer(CloudSponsoredState.declined) }
          .disabled(busy)
      }
    } else if notice {
      WorkSponsoredCTA(title: "Got it", primary: true, fill: fill) { onDismiss() }
        .disabled(busy)
    } else {
      WorkSponsoredCTA(title: "Show sponsored cards", fill: fill) {
        if confirmYes {
          confirmGeneration = AccountCloudStore.shared.generation
          confirming = true
        } else {
          answer(CloudSponsoredState.granted)
        }
      }
      .disabled(busy)
    }
    if adWords == nil {
      let no = notice ? "Turn off" : "No thanks"
      WorkSponsoredCTA(title: smallNeedsCards ? "\(no), use my \(words.unit)" : no, fill: fill) { answer(CloudSponsoredState.declined) }
        .disabled(busy)
    }
  }

  private var howItWorks: some View {
    Button {
      if let url = URL(string: "https://ade-app.dev/privacy#sponsored") { UIApplication.shared.open(url) }
    } label: {
      HStack(spacing: 3) {
        Text("How it works")
        Image(systemName: "arrow.up.right").font(.system(size: 9, weight: .bold))
      }
    }
    .buttonStyle(.plain)
    .font(.system(size: 12))
    .foregroundStyle(ADEColor.textMuted)
    .frame(minHeight: 28)
  }

  private func answer(_ consent: String, confirmed: Bool = false, since: Int? = nil) {
    guard !busy else { return }
    busy = true
    error = nil
    let v3 = adWords != nil
    // The account that answered; one signed in while the save was out keeps its own notice.
    let generation = since ?? AccountCloudStore.shared.generation
    Task {
      switch await cloudSaveSponsoredConsent(consent, confirmed: confirmed, since: since, noticeSeen: v3) {
      case .failure(let failure): error = failure.message
      case .success:
        // Pricing v3: one answer for the account; the save already read the prices again.
        if v3, generation == AccountCloudStore.shared.generation { CloudSponsoredStore.shared.noteAdsNoticeAnswered() }
      }
      busy = false
    }
  }
}

/// The head row both cards share: the brand's mark, the brand, "Sponsored",
/// then Learn more and hide at the top right, so the ad's own text below gets
/// the card's whole width. When the row does not fit (a narrow phone, a long
/// brand), Learn more moves under the text and hide stays top right.
private struct WorkSponsoredCardLayout<Copy: View>: View {
  let ad: CloudSponsoredAd
  let test: Bool
  let onHide: () -> Void
  @ViewBuilder var copy: () -> Copy

  var body: some View {
    // The copy has no width of its own (it wraps to what it is given), so
    // only the head row decides which layout fits.
    ViewThatFits(in: .horizontal) {
      VStack(alignment: .leading, spacing: 4) {
        head(.full)
        copyBox
      }
      VStack(alignment: .leading, spacing: 4) {
        head(.tight)
        copyBox
      }
      VStack(alignment: .leading, spacing: 4) {
        head(.tightest)
        copyBox
      }
      VStack(alignment: .leading, spacing: 4) {
        head(.noCTA)
        copyBox
        outlinedCTA
          .frame(maxWidth: .infinity, alignment: .trailing)
          .padding(.top, 2)
      }
    }
  }

  /// The head row, widest first: with the brand's mark and an outlined
  /// button; without the mark and with Learn more as a plain link (a phone);
  /// the same without a test ad's "test" mark; and without Learn more, which
  /// then sits under the text.
  private enum Head { case full, tight, tightest, noCTA }

  private var copyBox: some View {
    copy().frame(idealWidth: 0, maxWidth: .infinity, alignment: .leading)
  }

  private var outlinedCTA: some View {
    WorkSponsoredCTA(title: ad.cta ?? "Learn more", external: true, compact: true) { workSponsoredOpen(ad.clickUrl) }
      .fixedSize()
  }

  private var linkCTA: some View {
    Button { workSponsoredOpen(ad.clickUrl) } label: {
      HStack(spacing: 3) {
        Text(ad.cta ?? "Learn more")
        Image(systemName: "arrow.up.right")
          .font(.system(size: 9, weight: .bold))
          .accessibilityHidden(true)
      }
      .font(.system(size: 11.5, weight: .medium))
      .foregroundStyle(ADEColor.textSecondary)
      .frame(minHeight: 28)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .fixedSize()
  }

  private func head(_ head: Head) -> some View {
    HStack(spacing: 6) {
      if head == .full { WorkSponsoredMonogram(name: ad.brand) }
      Text(ad.brand)
        .font(.system(size: 11.5, weight: .medium))
        .foregroundStyle(ADEColor.textSecondary)
        .lineLimit(1)
      Text("· \(head == .tightest ? "Sponsored" : workSponsoredLabel(test: test, ad: ad))")
        .font(.system(size: 11.5))
        .foregroundStyle(ADEColor.textMuted)
        .lineLimit(1)
        .layoutPriority(1)
      Spacer(minLength: 6)
      switch head {
      case .full: outlinedCTA
      case .tight, .tightest: linkCTA
      case .noCTA: EmptyView()
      }
      Button(action: onHide) {
        Image(systemName: "xmark")
          .font(.system(size: 10, weight: .bold))
          .foregroundStyle(ADEColor.textMuted)
          .frame(width: 28, height: 28)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .padding(.vertical, -4)
      .padding(.leading, -4)
      .padding(.trailing, -6)
      .accessibilityLabel("Hide this card")
    }
  }
}

/// One sponsored card under the reply: the head row, then the title and the
/// text. Its view counts once half of it is on screen.
struct WorkSponsoredAdCard: View {
  let ad: CloudSponsoredAd
  let test: Bool
  @ObservedObject var slot: WorkSponsoredSlotModel
  @ObservedObject private var store = CloudSponsoredStore.shared
  let onHide: () -> Void

  var body: some View {
    WorkSponsoredFrame {
      WorkSponsoredCardLayout(ad: ad, test: test, onHide: onHide) {
        VStack(alignment: .leading, spacing: 3) {
          Button { workSponsoredOpen(ad.clickUrl) } label: {
            Text(ad.title)
              .font(.system(size: 13.5, weight: .semibold))
              .foregroundStyle(ADEColor.textPrimary)
              .multilineTextAlignment(.leading)
              .fixedSize(horizontal: false, vertical: true)
          }
          .buttonStyle(.plain)
          if !ad.text.isEmpty {
            Text(ad.text)
              .font(.system(size: 12.5))
              .foregroundStyle(ADEColor.textSecondary)
              .lineSpacing(1.5)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Sponsored: \(ad.brand)")
    .task(id: "\(ad.id)|\(slot.halfOnScreen)|\(store.appActive)") {
      guard slot.halfOnScreen, store.appActive else { return }
      store.noteViewed(ad)
      // A changed id (scrolled away, app in the background) cancels this before the second is up.
      try? await Task.sleep(for: CloudSponsoredStore.viewableAfter)
      if !Task.isCancelled { store.noteViewable(ad) }
    }
  }
}

/// The docked card above the prompt box, as wide as the prompt box: the head
/// row, then the title and text as one line that wraps, never cut off
/// (Gravity's ask). Floats over the thread like the other rows above the
/// prompt box, so it carries its own glass. On screen whenever it draws (the
/// chat is on screen), so its view counts once it shows.
struct WorkSponsoredDockCard: View {
  let ad: CloudSponsoredAd
  let test: Bool
  @ObservedObject private var store = CloudSponsoredStore.shared
  let onHide: () -> Void

  var body: some View {
    WorkSponsoredCardLayout(ad: ad, test: test, onHide: onHide) {
      Button { workSponsoredOpen(ad.clickUrl) } label: {
        (Text(ad.title).fontWeight(.semibold).foregroundStyle(ADEColor.textPrimary)
          + Text(ad.text.isEmpty ? "" : " — \(ad.text)").foregroundStyle(ADEColor.textSecondary))
          .font(.system(size: 13))
          .multilineTextAlignment(.leading)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("\(ad.title). \(ad.text)")
    }
    .padding(.leading, 12)
    .padding(.trailing, 10)
    .padding(.vertical, 9)
    .frame(maxWidth: .infinity, alignment: .leading)
    .workChatGlass(in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Sponsored: \(ad.brand)")
    .task(id: "\(ad.id)|\(store.appActive)") {
      guard store.appActive else { return }
      store.noteViewed(ad)
      // A changed id (scrolled away, app in the background) cancels this before the second is up.
      try? await Task.sleep(for: CloudSponsoredStore.viewableAfter)
      if !Task.isCancelled { store.noteViewable(ad) }
    }
  }
}

/// The inline format: one linked sentence at the end of the reply, in the
/// reply's own flow and size, quieter. A small "Sponsored · brand" tag, the
/// ad's text as an underlined link to Gravity's tracked link, then hide. Its
/// view counts once half of it is on screen.
struct WorkSponsoredInlineLine: View {
  let ad: CloudSponsoredAd
  let test: Bool
  @ObservedObject var slot: WorkSponsoredSlotModel
  @ObservedObject private var store = CloudSponsoredStore.shared
  let onHide: () -> Void

  /// The hide mark's link: handled here, never opened.
  private static let hideURL = URL(string: "ade-sponsored:hide")!

  /// One run of text, so it wraps as the reply's own last sentence does: the
  /// tag, the ad's text as an underlined link (with its arrow), then hide.
  private var sentence: AttributedString {
    var tag = AttributedString("\(workSponsoredLabel(test: test, ad: ad)) · \(ad.brand)\u{2002}")
    tag.font = .caption
    tag.foregroundColor = ADEColor.textMuted
    var link = AttributedString(ad.text)
    link.link = URL(string: ad.clickUrl)
    link.foregroundColor = ADEColor.textSecondary
    link.underlineStyle = Text.LineStyle(pattern: .solid, color: ADEColor.textSecondary.opacity(0.4))
    var arrow = AttributedString("\u{2009}\u{2197}\u{FE0E}")
    arrow.link = URL(string: ad.clickUrl)
    arrow.font = .caption.weight(.semibold)
    arrow.foregroundColor = ADEColor.textMuted
    var gap = AttributedString("\u{2002}")
    gap.font = .caption
    var hide = AttributedString("\u{2009}\u{2715}\u{2009}")
    hide.link = Self.hideURL
    hide.font = .caption.weight(.semibold)
    hide.foregroundColor = ADEColor.textMuted
    return tag + link + arrow + gap + hide
  }

  var body: some View {
    Text(sentence)
      .font(WorkChatTypography.body)
      .tint(ADEColor.textSecondary)
      .multilineTextAlignment(.leading)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
      .environment(\.openURL, OpenURLAction { url in
        if url == Self.hideURL { onHide() } else { workSponsoredOpen(url.absoluteString) }
        return .handled
      })
      .accessibilityLabel("Sponsored, \(ad.brand): \(ad.text)")
      .accessibilityAddTraits(.isLink)
      .accessibilityAction { workSponsoredOpen(ad.clickUrl) }
      .accessibilityAction(named: "Hide this sponsored line", onHide)
      .task(id: "\(ad.id)|\(slot.inlineHalfOnScreen)|\(store.appActive)") {
        guard slot.inlineHalfOnScreen, store.appActive else { return }
        store.noteViewed(ad)
        // A changed id (scrolled away, app in the background) cancels this before the second is up.
        try? await Task.sleep(for: CloudSponsoredStore.viewableAfter)
        if !Task.isCancelled { store.noteViewable(ad) }
      }
  }
}

// MARK: - Gravity's renderer

/// The one Gravity instance the cards draw with. Keyless on purpose: ADE's
/// Gravity key is the account server's secret, and the server asks for the
/// ads. On the phone the SDK only draws a card, sends its view and
/// viewability links, and opens its tracked link, none of which takes a key.
private let workSponsoredGravity = Gravity(apiKey: "")

/// Where a Gravity-drawn card sits: in the transcript (under the reply, or
/// at its end), or docked above the prompt box, floating over the thread.
enum WorkSponsoredGravityPlace {
  case transcript
  case dock
}

/// Gravity's design tokens (`$card`, `$border`, `$primary`...) in ADE's own
/// colors, so the card reads as ADE's in light and dark: the quiet fill and
/// hairline of ADE's sponsored card in the transcript, the prompt box's glass
/// in the dock, ADE's text tones, and the accent for the one filled button.
/// `$primary` is opaque: designs use it for text as well as for fills.
private enum WorkSponsoredGravityTheme {
  static let transcript = theme(card: ADEColor.textPrimary.opacity(0.02), radius: 12)
  /// The card's own fill is the glass behind it.
  static let dock = theme(card: .clear, radius: 14)

  private static func theme(card: Color, radius: CGFloat) -> GravityTheme {
    GravityTheme(
      background: ADEColor.pageBackground,
      foreground: ADEColor.textPrimary,
      card: card,
      cardForeground: ADEColor.textPrimary,
      primary: ADEColor.accent,
      primaryForeground: Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 0.05, alpha: 1) : .white }),
      muted: ADEKit.track,
      mutedForeground: ADEColor.textSecondary,
      accent: ADEKit.pressed,
      accentForeground: ADEColor.textPrimary,
      border: ADEKit.edge,
      radius: radius
    )
  }
}

/// A sponsored card in Gravity's own design (`CloudSponsoredAd.gravity`),
/// drawn by Gravity's renderer (`SpecAdView`) in ADE's colors, under the reply
/// and docked above the prompt box (the inline format is ADE's own linked
/// sentence, `WorkSponsoredInlineLine`). The renderer sends the card's view link once half of it is on
/// screen, and its measured and viewable links, and opens Gravity's tracked
/// link on a tap; so nothing here calls `noteViewed` (that would count the
/// view twice). ADE keeps the rest: the place, the one card on screen, and
/// hide, a small round badge on the card's top right corner, outside the
/// design so it never covers the design's own "Sponsored" or its copy.
struct WorkSponsoredGravityCard: View {
  let ad: CloudSponsoredAd
  let gravity: AdResponse
  /// The chat: the renderer's session (it only labels feedback, which ADE leaves off).
  let sessionId: String
  var place: WorkSponsoredGravityPlace = .transcript
  let onHide: () -> Void

  /// The hide badge's size, and how far it reaches past the card's top and
  /// right edges (its center sits on the corner). The card keeps that much
  /// room above it, so its slot's frame holds the whole badge.
  private static let badge: CGFloat = 22
  private static var overhang: CGFloat { badge / 2 }

  var body: some View {
    card
      .overlay(alignment: .topTrailing) { hideBadge }
      .padding(.top, Self.overhang)
      .frame(maxWidth: .infinity, alignment: .leading)
      // No label of its own: the design's link already reads as the whole
      // card, its "Sponsored" included (a label here hid the card's children).
      .accessibilityElement(children: .contain)
  }

  @ViewBuilder
  private var card: some View {
    switch place {
    case .transcript:
      SpecAdView(ad: gravity, gravity: workSponsoredGravity, sessionId: sessionId, theme: WorkSponsoredGravityTheme.transcript, showFeedback: false)
    case .dock:
      SpecAdView(ad: gravity, gravity: workSponsoredGravity, sessionId: sessionId, theme: WorkSponsoredGravityTheme.dock, showFeedback: false)
        .workChatGlass(in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
  }

  /// A 44 pt target around the badge, reaching out past the corner more than
  /// into the card: inside the card it stays within the design's padding,
  /// clear of its "Sponsored" label.
  private var hideBadge: some View {
    let target: CGFloat = 44
    let inside: CGFloat = 14
    let shift = target - inside
    return Button(action: onHide) {
      Image(systemName: "xmark")
        .font(.system(size: 8.5, weight: .bold))
        .foregroundStyle(ADEColor.textSecondary)
        .frame(width: Self.badge, height: Self.badge)
        .background(ADEColor.raisedBackground, in: Circle())
        .overlay(Circle().strokeBorder(ADEColor.border, lineWidth: 0.75))
        .padding(.leading, inside - Self.overhang)
        .padding(.bottom, inside - Self.overhang)
        .frame(width: target, height: target, alignment: .bottomLeading)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .offset(x: shift, y: -shift)
    .accessibilityLabel("Hide this card")
    // Read after the card it hides.
    .accessibilitySortPriority(-1)
  }
}

// MARK: - Someone is watching (`useSponsoredViewer`)

/// Draws nothing. While a chat or terminal of an ADE Cloud computer is on
/// screen and the account hasn't said no, tells the account server so at
/// most every few minutes, and at once when the answer changes (`POST
/// /cloud/sponsored/seen`): the Index answers an agent there only while
/// someone watches, and only while their yes holds where they are. A yes
/// that doesn't hold here reads as unanswered, and this look clears the
/// earlier one on the server (`useSponsoredViewer`). Its own view, so the screen that
/// carries it doesn't redraw for the account or the app's state.
struct WorkSponsoredViewerBeacon: View {
  /// The ADE Cloud lane computer on screen; nil on the person's own machine.
  let instanceId: String?
  /// The chat's slot, told whether the chat screen is on screen; nil for a terminal.
  var slot: WorkSponsoredSlotModel? = nil
  /// The chat on screen when it runs an ADE Free Models model, on any machine
  /// (`WorkSponsoredReplySlot.freeModels`): the account server is told it is
  /// watched (`POST /cloud/free-models/seen`), since the model runs only then.
  var freeModelsChatId: String? = nil
  @ObservedObject private var store = CloudSponsoredStore.shared
  @ObservedObject private var accountStore = AccountCloudStore.shared
  /// The screen that carries this is on screen (appeared and not covered).
  @State private var visible = false

  private var enabled: Bool { cloudChatAdsMayShow() }

  /// The person agreed to ADE Free Models' cards, and they run here.
  private var freeEnabled: Bool {
    guard let state = accountStore.account?.freeModels else { return false }
    return state.available && state.granted
  }

  var body: some View {
    Color.clear
      .frame(width: 0, height: 0)
      .accessibilityHidden(true)
      .onAppear {
        visible = true
        slot?.setChatVisible(true)
      }
      .onDisappear {
        visible = false
        slot?.setChatVisible(false)
      }
      // A changed answer reports at once (California, Global Privacy Control).
      .onChange(of: accountStore.account?.sponsored?.consent) { store.forgetSeen() }
      .task(id: "\(instanceId ?? "")|\(enabled)|\(store.appActive)|\(visible)|\(accountStore.account?.sponsored?.consent ?? "none")") {
        guard let instanceId, enabled, store.appActive, visible else { return }
        while !Task.isCancelled {
          await store.noteSeen(instanceId: instanceId)
          try? await Task.sleep(for: .seconds(CloudSponsoredStore.seenInterval))
        }
      }
      // An ADE Free Models chat on screen: said at once, then every few minutes, only while the app is in front.
      .onChange(of: accountStore.account?.freeModels?.consent) { store.forgetSeen() }
      .task(id: "\(freeModelsChatId ?? "")|\(freeEnabled)|\(store.appActive)|\(visible)") {
        guard let chatId = freeModelsChatId, freeEnabled, store.appActive, visible else { return }
        while !Task.isCancelled {
          await store.noteFreeModelsSeen(chatId: chatId)
          try? await Task.sleep(for: .seconds(CloudSponsoredStore.seenInterval))
        }
      }
  }
}
