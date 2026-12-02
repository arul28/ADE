import SwiftUI

// The messages DAEX Cloud holds for a chat whose computer is asleep or
// gone: their rows in the thread, the sign-in one waits on, and the follow
// that reads the chat again when one leaves the queue.

/// A queued message waits behind an earlier message of the chat that waits
/// for a sign-in: the computer sends a chat's messages one at a time, so it
/// waits for that sign-in, not for a wake (the desktop's `heldBySignIn`).
func cloudQueuedHeldBySignIn(_ message: CloudChatQueuedMessage, in messages: [CloudChatQueuedMessage]) -> Bool {
  guard message.state == "queued", let index = messages.firstIndex(where: { $0.messageId == message.messageId }) else { return false }
  return messages[..<index].contains { $0.state == "waiting_for_sign_in" }
}

/// A failed held message's sentence. The server's ending for a new computer
/// deleted before it finished names a launch's Retry, which a held message
/// doesn't have: say what this row offers instead.
func cloudHeldMessageFailure(_ error: String, canPutBack: Bool) -> String {
  let launchDeleted = [
    "This launch's \(Brand.cloudName) computer was deleted before it finished. Retry makes a new one.",
    "This launch's ADE Cloud computer was deleted before it finished. Retry makes a new one.",
  ]
  guard launchDeleted.contains(error) else { return error }
  let again = canPutBack ? "Put it back and send it again to make a new one." : "Send it again to make a new one."
  return "The new \(Brand.cloudName) computer for this chat was deleted before it finished. \(again)"
}

/// The messages ADE Cloud holds for a CLI copy whose computer was deleted,
/// above its composer, read from the server so a send from another device
/// shows too. Each one says where it is; one waiting on a provider sign-in
/// shows that step. A chat draws its held messages in its thread instead
/// (`CloudHeldMessageRow`).
struct CloudQueuedMessagesView: View {
  /// The account machine key the chat is saved under, and the chat id.
  let accountMachineKey: String
  let chatId: String
  /// Puts a failed message's text back in the composer. Nil: no "Put back".
  var onPutBack: ((String) -> Void)? = nil
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var store = AccountCloudStore.shared
  private var syncService: SyncService { syncPublishes.service }
  @State private var cancelling: String?
  /// Why the last Cancel did not work, by message id (the server's sentence).
  @State private var cancelError: (messageId: String, message: String)?

  var body: some View {
    let messages = store.visibleMessages(machineKey: accountMachineKey, chatId: chatId)
    if !messages.isEmpty {
      VStack(alignment: .trailing, spacing: 8) {
        ForEach(messages, id: \.messageId) { message in
          row(message, heldBySignIn: cloudQueuedHeldBySignIn(message, in: messages))
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 6)
      // The transcript scrolls under this inset: keep the rows readable.
      .background(ADEColor.pageBackground.opacity(0.94))
      .adeInspectable("CloudLane.Queued")
    }
  }

  private func row(_ message: CloudChatQueuedMessage, heldBySignIn: Bool) -> some View {
    VStack(alignment: .trailing, spacing: 6) {
      if let text = message.text, !text.isEmpty {
        Text(text)
          .font(.body)
          .foregroundStyle(ADEColor.textPrimary)
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .background(ADEColor.accent.opacity(0.14), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
          .frame(maxWidth: .infinity, alignment: .trailing)
      }
      HStack(spacing: 6) {
        if message.state == "queued" || message.state == "sending" {
          ProgressView().controlSize(.mini)
        }
        Text(statusText(message, heldBySignIn: heldBySignIn))
          .font(.caption)
          .foregroundStyle(message.state == "failed" ? ADEColor.danger : ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
        if message.state == "queued" {
          Button(cancelling == message.messageId ? "Cancelling…" : "Cancel") {
            cancelling = message.messageId
            cancelError = nil
            Task {
              if let failure = await store.cancelQueued(machineKey: accountMachineKey, chatId: chatId, messageId: message.messageId, using: syncService) {
                cancelError = (message.messageId, failure)
                // The computer may have taken it meanwhile: show its state now.
                await store.reconcile(machineKey: accountMachineKey, chatId: chatId, using: syncService)
              }
              cancelling = nil
            }
          }
          .font(.caption.weight(.semibold))
          .buttonStyle(.borderless)
          .tint(ADEColor.accent)
          .disabled(cancelling != nil)
        }
        if message.state == "failed" {
          if let onPutBack, let text = message.text, !text.isEmpty {
            Button("Put back") {
              onPutBack(text)
              store.hideFailedMessage(message.messageId)
            }
            .font(.caption.weight(.semibold))
            .buttonStyle(.borderless)
            .tint(ADEColor.accent)
            .adeInspectable("CloudLane.Queued.PutBack")
          }
          Button("Dismiss") { store.hideFailedMessage(message.messageId) }
            .font(.caption.weight(.semibold))
            .buttonStyle(.borderless)
            .tint(ADEColor.accent)
            .adeInspectable("CloudLane.Queued.Dismiss")
        }
      }
      if let cancelError, cancelError.messageId == message.messageId {
        Text(cancelError.message)
          .font(.caption)
          .foregroundStyle(ADEColor.danger)
          .fixedSize(horizontal: false, vertical: true)
      }
      if message.state == "waiting_for_sign_in", let signIn = message.signIn {
        CloudSignInStepDetail(signIn: signIn, instanceId: syncService.cloudServerInstances.first { $0.machineKey?.lowercased() == accountMachineKey.lowercased() }?.id) {
          await store.reconcile(machineKey: accountMachineKey, chatId: chatId, using: syncService)
        }
        .padding(12)
        .adeKitCard(padding: nil)
      }
    }
  }

  private func statusText(_ message: CloudChatQueuedMessage, heldBySignIn: Bool) -> String {
    switch message.state {
    case "queued":
      return heldBySignIn ? "Queued · waits for a sign-in on the computer" : "Queued · waking your \(Brand.cloudName) computer…"
    case "sending": return "Sending to the agent…"
    case "waiting_for_sign_in": return "Waiting for a sign-in"
    case "failed":
      guard let error = message.error else { return "Not sent. \(Brand.cloudName) didn't say why." }
      return cloudHeldMessageFailure(error, canPutBack: onPutBack != nil && nonEmptyTrimmed(message.text) != nil)
    default: return "Waiting"
    }
  }
}

/// The messages ADE Cloud holds for a chat, as the chat's thread draws them:
/// each one as the person's own message at the end of the thread, the way
/// a send to an awake computer looks, with the thread's working line while
/// the server moves it. Only a message that needs the person says so: a
/// failed one (with Put back and Dismiss) and one waiting for a sign-in.
/// Every action goes to the chat's own account machine key.
struct WorkCloudHeldThread {
  /// `AccountCloudStore.threadMessages` less the ones the transcript shows.
  var messages: [CloudChatQueuedMessage]
  /// Cancels a queued message; nil when it worked, else the server's sentence.
  var onCancel: @MainActor (String) async -> String?
  /// Puts a failed message's text back in the composer. Nil: no "Put back".
  var onPutBack: (@MainActor (CloudChatQueuedMessage) -> Void)?
  var onDismiss: @MainActor (String) -> Void

  /// The agent is on it: a message the server still moves, or one it just
  /// delivered that the transcript does not show yet. Not while a sign-in
  /// holds the chat (one message waits for it, and every later one behind
  /// it): that needs the person, and the rows say so (desktop `cloudQueueWaitLine`).
  var isWorking: Bool {
    guard !messages.contains(where: { $0.state == "waiting_for_sign_in" }) else { return false }
    return messages.contains { $0.isMoving || $0.state == "delivered" }
  }

  /// Stop before any turn runs: the messages still queued never reached the
  /// computer, so Stop takes them back, as their own Cancel does (desktop
  /// `interrupt`'s starting-only path). True when every held message was
  /// still queued, so no turn can have started and nothing else needs
  /// stopping. `failure` is the server's sentence for one that couldn't be taken back.
  @MainActor
  func takeBackQueued() async -> (nothingReachedComputer: Bool, failure: String?) {
    var failure: String?
    for message in messages where message.state == "queued" {
      if let sentence = await onCancel(message.messageId) { failure = failure ?? sentence }
    }
    return (messages.allSatisfy { $0.state == "queued" } && failure == nil, failure)
  }

  /// When the oldest of those was sent, for the working line's clock.
  var workingSince: Date? {
    messages.first { $0.isMoving || $0.state == "delivered" }?.createdAt
      .map { Date(timeIntervalSince1970: $0 / 1000) }
  }

  /// One stand-in user message at the held send's time, so the working
  /// line's clock starts at the send, not at the transcript's last row.
  func workingAnchor(sessionId: String) -> [WorkChatEnvelope] {
    [WorkChatEnvelope(
      sessionId: sessionId,
      timestamp: workDateFormatter.string(from: workingSince ?? Date()),
      sequence: nil,
      event: .userMessage(text: "", attachments: nil, turnId: nil, steerId: nil, deliveryState: nil, processed: nil)
    )]
  }

  /// What a row draws, for its revision: a change reconfigures that row only.
  static func revision(_ message: CloudChatQueuedMessage) -> Int {
    var hasher = Hasher()
    hasher.combine(message.state)
    hasher.combine(message.text)
    hasher.combine(message.error)
    return hasher.finalize()
  }
}

/// The held messages on their own, for a chat the phone cannot draw yet
/// (no cached row, or its thread still loading): the same rows and working
/// line the thread draws, so a queued send keeps its bubble and Cancel and a
/// failed one its Put back and Dismiss. Only the destination's loading and
/// unavailable states use it; once the chat view shows, its thread owns them.
struct CloudHeldMessagesStandalone: View {
  let thread: WorkCloudHeldThread
  let sessionId: String

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 12) {
        ForEach(thread.messages, id: \.messageId) { message in
          CloudHeldMessageRow(message: message, maxUserBubbleWidth: nil, thread: thread)
        }
        if thread.isWorking {
          WorkActivityIndicator(
            transcript: thread.workingAnchor(sessionId: sessionId),
            precomputedPresentation: WorkActivityIndicator.Presentation(label: "Working", detail: nil, tint: ADEColor.accent),
            isStreaming: true
          )
          .frame(maxWidth: .infinity, alignment: .leading)
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
    }
    .defaultScrollAnchor(.bottom)
    .adeInspectable("Work.Chat.CloudHeldStandalone")
  }
}

/// One held message in a chat's thread: the person's own bubble, as any
/// sent message. Under it, only what the person can do: a quiet Cancel
/// while it waits for the computer, the server's sentence with Put back and
/// Dismiss when it failed, a short line while it waits for a sign-in (the
/// sign-in step itself sits above the composer, `CloudQueueSignInSteps`).
struct CloudHeldMessageRow: View {
  let message: CloudChatQueuedMessage
  var maxUserBubbleWidth: CGFloat?
  let thread: WorkCloudHeldThread
  @State private var cancelling = false
  @State private var cancelError: String?

  private var bubble: WorkChatMessage {
    WorkChatMessage(
      id: "cloud-held-\(message.messageId)",
      role: "user",
      markdown: message.text ?? "",
      timestamp: message.createdAt.map { workDateFormatter.string(from: Date(timeIntervalSince1970: $0 / 1000)) } ?? "",
      turnId: nil,
      itemId: nil,
      // A failed one wears the thread's own "Couldn't send" mark.
      deliveryState: message.state == "failed" ? "failed" : nil
    )
  }

  var body: some View {
    VStack(alignment: .trailing, spacing: 2) {
      WorkChatMessageBubble(message: bubble, maxUserBubbleWidth: maxUserBubbleWidth, onOpenFullOutput: {})
      footer
        .frame(maxWidth: maxUserBubbleWidth ?? 360, alignment: .trailing)
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
    .adeInspectable("Work.Chat.CloudHeldMessage", metadata: ["state": message.state])
  }

  /// The state's line, then a failed Cancel's sentence (the message may
  /// have moved on while the Cancel was out), unless the message failed
  /// since: its own sentence, Put back and Dismiss say what happened then.
  private var footer: some View {
    VStack(alignment: .trailing, spacing: 0) {
      stateFooter
      if let cancelError, message.state != "failed" {
        errorText(cancelError)
      }
    }
  }

  @ViewBuilder
  private var stateFooter: some View {
    switch message.state {
    case "queued":
      if cloudQueuedHeldBySignIn(message, in: thread.messages) {
        Text("Waits for a sign-in on the computer")
          .font(.caption2.weight(.semibold))
          .foregroundStyle(ADEColor.textMuted)
          .padding(.horizontal, 2)
          .padding(.top, 1)
      }
      Button {
        cancel()
      } label: {
        Text(cancelling ? "Cancelling…" : "Cancel")
          .font(.caption2.weight(.semibold))
          .foregroundStyle(ADEColor.textMuted)
          .padding(.horizontal, 4)
          .frame(minWidth: 44, minHeight: 44, alignment: .trailing)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(cancelling)
      .accessibilityLabel("Cancel this message")
      .accessibilityHint("\(Brand.cloudName) won't send it.")
      .adeInspectable("CloudLane.Queued.Cancel")
    case "failed":
      VStack(alignment: .trailing, spacing: 0) {
        errorText(message.error.map { cloudHeldMessageFailure($0, canPutBack: thread.onPutBack != nil && nonEmptyTrimmed(message.text) != nil) }
          ?? "\(Brand.cloudName) didn't say why.")
        HStack(spacing: 4) {
          if let onPutBack = thread.onPutBack, nonEmptyTrimmed(message.text) != nil {
            actionButton("Put back", hint: "Puts the text back in the message field.") { onPutBack(message) }
              .adeInspectable("CloudLane.Queued.PutBack")
          }
          actionButton("Dismiss", hint: "Removes it from the chat.") { thread.onDismiss(message.messageId) }
            .adeInspectable("CloudLane.Queued.Dismiss")
        }
      }
    case "waiting_for_sign_in":
      Text("Waiting for a sign-in")
        .font(.caption2.weight(.semibold))
        .foregroundStyle(ADEColor.textMuted)
        .padding(.horizontal, 2)
        .padding(.top, 1)
    default:
      EmptyView()
    }
  }

  private func errorText(_ text: String) -> some View {
    Text(text)
      .font(.caption2)
      .foregroundStyle(ADEColor.danger)
      .multilineTextAlignment(.trailing)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, 2)
      .padding(.top, 2)
  }

  private func actionButton(_ title: String, hint: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title)
        .font(.caption.weight(.semibold))
        .foregroundStyle(ADEColor.accent)
        .padding(.horizontal, 6)
        .frame(minWidth: 44, minHeight: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityHint(hint)
  }

  private func cancel() {
    guard !cancelling else { return }
    cancelling = true
    cancelError = nil
    Task { @MainActor in
      cancelError = await thread.onCancel(message.messageId)
      cancelling = false
    }
  }
}

/// The sign-in a held message waits for, above the chat's composer: the
/// step to finish (`CloudSignInStepDetail`), nothing else. The message
/// itself is in the thread.
struct CloudQueueSignInSteps: View {
  let accountMachineKey: String
  let chatId: String
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var store = AccountCloudStore.shared
  private var syncService: SyncService { syncPublishes.service }

  var body: some View {
    let waiting = store.threadMessages(machineKey: accountMachineKey, chatId: chatId)
      .filter { $0.state == "waiting_for_sign_in" && $0.signIn != nil }
    if !waiting.isEmpty {
      VStack(spacing: 8) {
        ForEach(waiting, id: \.messageId) { message in
          if let signIn = message.signIn {
            CloudSignInStepDetail(signIn: signIn, instanceId: syncService.cloudServerInstances.first { $0.machineKey?.lowercased() == accountMachineKey.lowercased() }?.id) {
              await store.reconcile(machineKey: accountMachineKey, chatId: chatId, using: syncService)
            }
            .padding(12)
            .adeKitCard(padding: nil)
          }
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 6)
      .adeInspectable("CloudLane.Queued.SignIn")
    }
  }
}

extension View {
  /// Follows the messages ADE Cloud holds for a cloud chat while the chat is
  /// open and the app is in front (the thread draws them, see
  /// `WorkCloudHeldThread`), and shows the sign-in step one waits for above
  /// the composer. When one leaves the queue the chat reads again: from the
  /// computer once it is up, else from the saved copy.
  func followsCloudQueue(fleetKey: String?, sessionId: String) -> some View {
    modifier(CloudQueueFollowModifier(fleetKey: fleetKey, sessionId: sessionId))
  }
}

private struct CloudQueueFollowModifier: ViewModifier {
  let fleetKey: String?
  let sessionId: String
  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  @ObservedObject private var store = AccountCloudStore.shared
  @Environment(\.scenePhase) private var scenePhase

  private var accountKey: String? {
    let sync = syncPublishes.service
    guard let fleetKey, sync.isCloudFleetKey(fleetKey) else { return nil }
    return sync.cloudAccountMachineKey(fleetKey: fleetKey)
  }

  func body(content: Content) -> some View {
    content
      .safeAreaInset(edge: .bottom, spacing: 0) {
        if let accountKey {
          CloudQueueSignInSteps(accountMachineKey: accountKey, chatId: sessionId)
        }
      }
      // Runs again when a send queues a message, when a sign-in lets one
      // move again, and when the app comes back.
      .task(id: "\(accountKey ?? "")|\(sessionId)|\(scenePhase == .active)|\(store.movingMessageCount(machineKey: accountKey ?? "", chatId: sessionId))") {
        guard let accountKey, let fleetKey, scenePhase == .active else { return }
        let sync = syncPublishes.service
        await AccountCloudStore.shared.followQueue(machineKey: accountKey, chatId: sessionId, using: sync) {
          // A message left the queue: the computer is up. Read the server's
          // list, connect with no wake, and read the chat again.
          sync.refreshCloudServerIfStale(force: true)
          await sync.cloudServerReadTask?.value
          if sync.cloudServerInstance(fleetKey: fleetKey)?.isAwake == true {
            if fleetKey == sync.focusedMachineKey {
              // The phone's own link: the fleet never dials it. The person's
              // send asked for it, so an automatic reconnect turned off for
              // this session (after a pairing or a disconnect) doesn't refuse it.
              await sync.dialFocusedLinkForPerson()
            } else {
              _ = await sync.machineFleet?.connect(machineKey: fleetKey, timeout: .seconds(20), wake: false)
            }
          }
          if let key = sync.chatThreadKey(for: sessionId) {
            sync.chatThreadRequestSnapshot(key, reason: "cloud queue delivered")
          }
        }
      }
  }
}
