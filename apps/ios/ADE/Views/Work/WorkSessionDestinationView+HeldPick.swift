import SwiftUI

// A model, level or Fast picked while a chat's turn runs waits on the phone
// for the next send (the desktop's `turnActive` guard).

extension WorkSessionDestinationView {
  /// A model pick waits on the phone while a turn runs, as on the desktop
  /// (`AgentChatPane`'s `turnActive` guard): on most providers the machine
  /// restarts the chat's runtime on a model change, which stops the turn. A
  /// chat stopped at a usage limit takes the pick at once, since the switch is
  /// what sends its held queue on.
  var holdsModelPicks: Bool {
    // A resting cloud chat holds every pick for its next send, which carries
    // them: a pick never wakes the computer on its own.
    if picksRideCloudSend { return true }
    guard chatTurnRuns else { return false }
    return composerChatSummary.map { workUsageLimitResumeModel(for: $0) == nil } ?? true
  }

  /// The chat runs on a resting cloud computer: its next send goes to the
  /// account's queue, which carries the held picks.
  var picksRideCloudSend: Bool {
    !personalChat && syncService.chatSendsThroughCloudAccount(sessionId: sessionId)
  }

  /// A model picked while a turn ran, held on the phone as the desktop holds
  /// it: the composer shows it, and the next send that starts a turn writes
  /// it first. Writing it during the turn would stop the turn on most
  /// providers. Kept by chat id beyond this view (`WorkHeldModelPickStore`).
  var heldModelPick: WorkHeldModelPick? {
    get { heldPicks.pick(for: sessionId) }
    nonmutating set { heldPicks.set(newValue, for: sessionId) }
  }

  /// The held pick of this chat; nil when there is none.
  func heldModelPick(for sessionId: String) -> WorkHeldModelPick? {
    heldPicks.pick(for: sessionId)
  }

  /// Holds a level or Fast for the next send: with a held model (it belongs
  /// to that model, and the chat still runs the old one), or alone on a
  /// resting cloud chat, whose next send carries it. False when nothing
  /// holds it and the chat takes it now.
  func holdPick(_ edit: (inout WorkHeldModelPick) -> Void) -> Bool {
    if var pick = heldModelPick(for: sessionId) {
      edit(&pick)
      heldModelPick = pick
      return true
    }
    guard picksRideCloudSend else { return false }
    var pick = WorkHeldModelPick(sessionId: sessionId, modelId: nil)
    edit(&pick)
    heldModelPick = pick
    return true
  }

  /// The held pick as a queued message carries it. The provider is the held
  /// model's own: the one the picker named at the pick, else DAEX Cloud's
  /// list, else the model id, so the computer waits on that provider's
  /// sign-in; with no new model, the chat's own.
  func cloudPicksForSend(_ pick: WorkHeldModelPick) -> CloudChatPicks {
    let current = composerChatSummary?.provider
    let provider = pick.modelId.flatMap { modelId in
      nonEmptyTrimmed(
        pick.provider
          ?? AccountCloudLaunchStore.shared.catalog?.providers.first { $0.models.contains { $0.id == modelId } }?.provider
          ?? workComposerRuntimeProvider(forModelId: modelId, currentProvider: current ?? "")
      )
    } ?? current
    return CloudChatPicks(
      provider: provider,
      modelId: pick.modelId,
      reasoningEffort: pick.reasoningEffort,
      fastMode: pick.fastMode
    )
  }

  /// Writes the held pick before a send that starts a turn, to the chat's
  /// own machine like every chat update. Answers false when the machine
  /// refused it: the pick stays held and the message is not sent.
  @MainActor
  func writeHeldModelPickBeforeSend() async -> Bool {
    guard let pick = heldModelPick(for: sessionId) else { return true }
    // The account's queue carries it with the message (`cloudPicksForSend`).
    if picksRideCloudSend { return true }
    let summary = composerChatSummary
    let modelChanged = pick.modelId.map { !workModelIdsEquivalent($0, summary?.modelId ?? summary?.model) } ?? false
    let effortChanged = pick.reasoningEffort.map { $0 != (summary?.reasoningEffort ?? "") } ?? false
    let fastChanged = pick.fastMode.map { $0 != summary?.effectiveFastMode } ?? false
    guard modelChanged || effortChanged || fastChanged else {
      heldModelPick = nil
      return true
    }
    do {
      _ = try await syncService.updateChatSession(
        sessionId: sessionId,
        modelId: modelChanged ? pick.modelId : nil,
        reasoningEffort: effortChanged ? pick.reasoningEffort : nil,
        codexFastMode: fastChanged ? pick.fastMode : nil
      )
      if heldModelPick == pick { heldModelPick = nil }
      return true
    } catch {
      CrashReporting.breadcrumb("work.held_pick", message: "apply_failed", data: ["error": CrashReporting.redactedErrorDescription(error)])
      ADEHaptics.error()
      errorMessage = error.localizedDescription
      return false
    }
  }
}

/// Held picks by chat id, beyond the chat's view: leaving the chat and
/// opening it again keeps the pick until a send applies it or the person
/// picks the chat's own model again. Chat ids are machine-minted UUIDs, so a
/// copy of a chat under the same id on another machine is the same chat.
/// In memory only; the account leaving drops them (`removeAll`).
@MainActor
final class WorkHeldModelPickStore: ObservableObject {
  static let shared = WorkHeldModelPickStore()
  @Published private var picks: [String: WorkHeldModelPick] = [:]

  private init() {}

  func pick(for sessionId: String) -> WorkHeldModelPick? { picks[sessionId] }

  func set(_ pick: WorkHeldModelPick?, for sessionId: String) {
    guard picks[sessionId] != pick else { return }
    picks[sessionId] = pick
  }

  func removeAll() {
    guard !picks.isEmpty else { return }
    picks = [:]
  }
}

/// A model picked while the chat's turn ran (`heldModelPick`), with the level
/// and Fast picked for it after. Nil fields were not picked: the chat keeps its own.
struct WorkHeldModelPick: Equatable {
  let sessionId: String
  /// Nil: only a level or Fast waits (a resting cloud chat holds those too).
  var modelId: String?
  /// The held model's provider as the picker knew it at the pick, so a send
  /// never guesses it from the id. Nil when the pick came from elsewhere
  /// (an upgrade offer, a free model): then the list, then the id, decide.
  var provider: String?
  var reasoningEffort: String?
  var fastMode: Bool?
}

/// The summary the composer shows while a pick is held: the held model,
/// level and Fast in place of the ones the chat runs now.
func workSummaryShowingHeldPick(_ summary: AgentChatSessionSummary?, _ pick: WorkHeldModelPick?) -> AgentChatSessionSummary? {
  guard var summary, let pick else { return summary }
  if let modelId = pick.modelId {
    summary.provider = pick.provider ?? workComposerRuntimeProvider(forModelId: modelId, currentProvider: summary.provider)
    summary.modelId = modelId
    summary.model = modelId
  }
  if let effort = pick.reasoningEffort { summary.reasoningEffort = effort }
  if let fast = pick.fastMode {
    summary.fastMode = fast
    summary.codexFastMode = fast
  }
  return summary
}
