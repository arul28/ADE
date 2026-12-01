import SwiftUI

#if DEBUG
/// Fixture screens for ADE with no computer, selected like the other Duo
/// fixtures:
///
///     xcrun simctl launch <udid> com.ade.ios -adePreviewScreen duo-cloud-chat-asleep
///
/// Each one draws the real views of the cloud flow (state lines, held
/// messages, setup card, machine menu, model list) from in-process data. The
/// transcript rows and the composer are stand-ins: a fixture has no chat
/// engine and no account server.
enum CloudNoComputerPreviews {
  @MainActor
  static func view(_ name: String) -> AnyView? {
    switch name {
    case "duo-cloud-chat-asleep":
      return AnyView(CloudChatFixture(state: .asleep))
    case "duo-cloud-chat-waking":
      return AnyView(CloudChatFixture(state: .waking))
    case "duo-cloud-chat-deleted":
      return AnyView(CloudChatFixture(state: .deleted))
    case "duo-cloud-chat-deleted-kept":
      // A kept lane: what happened, its branch and the queue's size.
      return AnyView(CloudChatFixture(state: .deleted, deleted: CloudDeletedComputerFacts(
        fate: cloudComputerFateSentence(.idle, deletedAt: 1_763_424_000_000),
        branch: "fix-flaky-upload-test",
        sizeLabel: cloudQueueSizeLabel(account: nil)
      )))
    case "duo-cloud-chat-deleted-picked":
      // A kept lane whose next computer the person sized Large in the line's menu.
      return AnyView(CloudChatFixture(state: .deleted, deleted: CloudDeletedComputerFacts(
        fate: cloudComputerFateSentence(.idle, deletedAt: 1_763_424_000_000),
        branch: "fix-flaky-upload-test",
        sizeLabel: cloudQueueSizeLabel(account: nil)
      ), pickedSize: "large"))
    case "duo-cloud-chat-deleted-blocked":
      return AnyView(CloudChatFixture(state: .deleted, deleted: CloudDeletedComputerFacts(
        fate: cloudComputerFateSentence(.plan, deletedAt: 1_763_424_000_000),
        branch: "fix-flaky-upload-test",
        sizeLabel: cloudQueueSizeLabel(account: nil),
        blocked: "This account has no \(Brand.cloudName) credits left this period. Your lanes and chats stay readable."
      )))
    case "duo-cloud-chat-queued":
      // Right after a send to an asleep chat: the person's own bubble and
      // the working line, as a send to an awake computer looks.
      return AnyView(CloudChatHeldFixture(queued: [
        CloudChatQueuedMessage(messageId: "m1", state: "queued", text: "Run the tests again and fix what fails."),
      ]))
    case "duo-cloud-chat-queued-connecting":
      // The same send while the chat has no cached row yet: the
      // destination's connecting frame draws the held messages.
      return AnyView(CloudChatHeldConnectingFixture(queued: [
        CloudChatQueuedMessage(messageId: "m1", state: "queued", text: "Run the tests again and fix what fails."),
        CloudChatQueuedMessage(
          messageId: "m3",
          state: "failed",
          text: "Now update the changelog.",
          error: "This lane's computer couldn't start. Your message wasn't sent."
        ),
      ]))
    case "duo-cloud-chat-failed":
      return AnyView(CloudChatHeldFixture(queued: [
        CloudChatQueuedMessage(
          messageId: "m3",
          state: "failed",
          text: "Run the tests again and fix what fails.",
          error: "This lane's computer couldn't start. Your message wasn't sent."
        ),
      ]))
    case "duo-cloud-chat-sign-in":
      return AnyView(CloudChatHeldFixture(queued: [
        CloudChatQueuedMessage(
          messageId: "m2",
          state: "waiting_for_sign_in",
          text: "Now update the changelog.",
          signIn: CloudNoComputerFixtureData.decode(#"{"provider":"claude","label":"Claude","kind":"url_paste","jobId":"j1","url":"https://example.com/sign-in/fake","needsPastedCode":true}"#)
        ),
      ]))
    case "duo-cloud-deleting-soon":
      return AnyView(CloudChatFixture(state: .asleep, deletingDays: 3))
    case "duo-cloud-refused-out_of_hours":
      // The server's code is still `out_of_hours`; the balance is credits.
      return AnyView(CloudChatFixture(state: .refused("This account has no \(Brand.cloudName) credits left this period. Your lanes and chats stay readable.")))
    case "duo-cloud-refused-too_many_awake":
      return AnyView(CloudChatFixture(state: .refused("Too many of your computers are awake at once. Put one you aren't using to sleep, then try again.")))
    case "duo-cloud-refused-account_blocked":
      return AnyView(CloudChatFixture(state: .refused("\(Brand.cloudName) is turned off for this account. Contact \(Brand.name) support if you think this is a mistake.")))
    case "duo-cloud-new-chat":
      return AnyView(CloudNewChatFixture(refusal: nil))
    case "duo-cloud-new-chat-setup", "duo-cloud-launch-page":
      return AnyView(CloudLaunchPageFixture(state: "waiting"))
    case "duo-cloud-launch-page-making":
      return AnyView(CloudLaunchPageFixture(state: "making"))
    case "duo-cloud-launch-rows":
      return AnyView(CloudLaunchRowsFixture())
    case "duo-cloud-lane-launch-card":
      return AnyView(CloudLaneLaunchCardFixture())
    case "duo-cloud-new-chat-refused":
      return AnyView(CloudNewChatFixture(refusal: "This account has no \(Brand.cloudName) credits left this period. Your lanes and chats stay readable."))
    case let name where name.hasPrefix("duo-cloud-sign-in-"):
      return CloudSignInFixture.view(String(name.dropFirst("duo-cloud-sign-in-".count)))
    case "duo-cloud-models":
      return AnyView(CloudModelsFixture())
    case "duo-cloud-lanes":
      return AnyView(CloudLanesFixture())
    case "duo-cloud-new-chat-free":
      // The real New Chat page of an account project with no computer's copy:
      // it opens on DAEX Cloud, nothing is signed in on the account, and the
      // DAEX Free Models reach it with no answer yet, so the draft starts on
      // one; Send opens the one-time sheet (`WorkCloudFreeModelsAskSheet`).
      return AnyView(CloudFreeNewChatFixture())
    default:
      return nil
    }
  }
}

enum CloudNoComputerFixtureData {
  static func decode<T: Decodable>(_ json: String) -> T {
    try! JSONDecoder().decode(T.self, from: Data(json.utf8))
  }

  static var catalog: CloudModelCatalog {
    decode(#"""
    {"providers":[
      {"provider":"claude","label":"Claude","remoteSignIn":"url_paste","defaultModelId":"anthropic/claude-sonnet-4-5","models":[{"id":"anthropic/claude-haiku-4-5","displayName":"Claude Haiku 4.5"},{"id":"anthropic/claude-sonnet-4-5","displayName":"Claude Sonnet 4.5"}]},
      {"provider":"codex","label":"Codex","remoteSignIn":"device","defaultModelId":"openai/gpt-5.1-codex","models":[{"id":"openai/gpt-5.1-codex","displayName":"GPT-5.1 Codex"}]},
      {"provider":"qwen","label":"Qwen","remoteSignIn":"api_key","defaultModelId":"qwen/qwen3-coder","models":[{"id":"qwen/qwen3-coder","displayName":"Qwen3 Coder"}]},
      {"provider":"antigravity","label":"Antigravity","remoteSignIn":"desktop","defaultModelId":"antigravity/gemini-3-pro","models":[{"id":"antigravity/gemini-3-pro","displayName":"Gemini 3 Pro"}]}
    ]}
    """#)
  }

  /// DAEX Cloud's list for a client that knows free models: the DAEX Free
  /// Models and OpenCode Zen's Big Pickle in OpenCode's group.
  static var freeCatalog: CloudModelCatalog {
    decode(#"""
    {"providers":[
      {"provider":"claude","label":"Claude","remoteSignIn":"url_paste","defaultModelId":"anthropic/claude-sonnet-4-5","models":[{"id":"anthropic/claude-sonnet-4-5","displayName":"Claude Sonnet 4.5"}]},
      {"provider":"codex","label":"Codex","remoteSignIn":"device","defaultModelId":"openai/gpt-5.1-codex","models":[{"id":"openai/gpt-5.1-codex","displayName":"GPT-5.1 Codex"}]},
      {"provider":"opencode","label":"OpenCode","remoteSignIn":"api_key","defaultModelId":"opencode/opencode/big-pickle","models":[
        {"id":"opencode/ade-free/deepseek-v4.1-flash","displayName":"DeepSeek V4.1 Flash","free":{"source":"ade-free","badge":"ad-supported"}},
        {"id":"opencode/ade-free/glm-5.3-flash","displayName":"GLM 5.3 Flash","free":{"source":"ade-free","badge":"ad-supported"}},
        {"id":"opencode/opencode/big-pickle","displayName":"Big Pickle","free":{"source":"opencode-zen","badge":"free"}}]}
    ]}
    """#)
  }

  /// A launch waiting on the Claude sign-in (`waiting`), making its computer
  /// (`making`), or failed (`failed`).
  static func launch(_ state: String, prompt: String = "Fix the README typo") -> AccountCloudLaunchStore.Entry {
    let stages: String
    let fields: String
    switch state {
    case "making":
      stages = #"[{"id":"computer","status":"running"}]"#
      fields = #""state":"making""#
    case "failed":
      stages = #"[{"id":"computer","status":"done"},{"id":"join","status":"done"},{"id":"clone","status":"failed"}]"#
      fields = #""state":"failed","error":"GitHub refused the clone: the repository is private and the computer has no access.""#
    default:
      stages = #"[{"id":"computer","status":"done"},{"id":"join","status":"done"},{"id":"clone","status":"done"}]"#
      fields = #""state":"waiting_for_sign_in","signIn":{"provider":"claude","label":"Claude","kind":"url_paste","jobId":"j1","url":"https://example.com/sign-in/fake","needsPastedCode":true}"#
    }
    let record = #"{"launchId":"l_\#(state)",\#(fields),"projectOrigin":"github.com/octocat/hello-world","laneName":"Fix the README typo","instanceId":"i_\#(state)","stages":\#(stages),"request":{"chat":{"provider":"claude","modelId":"anthropic/claude-sonnet-4-5","prompt":"Fix the README typo"}}}"#
    return AccountCloudLaunchStore.Entry(
      launchId: state,
      origin: "github.com/octocat/hello-world",
      prompt: prompt,
      provider: "claude",
      modelId: "anthropic/claude-sonnet-4-5",
      record: decode(record),
      startError: nil,
      body: nil
    )
  }
}

/// The first provider sign-in of a cloud start (`duo-cloud-sign-in-<variant>`),
/// each with a fake link and a fake code: `claude` (every way out, nothing
/// charged), `devin` (a changed page, a Medium computer's charge), `device`,
/// `api_key`, `old` (an older server: no new field), `ended` (failed in the
/// step, with the end note) on the launch card; `checking`, `refused` and
/// `accepted` (the code box after a send), and `consent` (the DAEX Free
/// Models sheet the free-model button opens) as the step alone.
private enum CloudSignInFixture {
  @MainActor
  static func view(_ variant: String) -> AnyView? {
    let soon = Date().timeIntervalSince1970 * 1000 + 30 * 60_000 + 30_000
    // The server's label for its first free model (`ADE_FREE_MODELS[0]`).
    let ways = #""freeModel":{"modelId":"opencode/ade-free/deepseek-v4.1-flash","label":"DeepSeek V4.1 Flash"},"ownComputer":true"#
    let free = #""charge":{"free":true,"sentence":"Nothing is charged if you cancel here."}"#
    let claude = #"{"provider":"claude","label":"Claude","kind":"url_paste","jobId":"j1","url":"https://example.com/sign-in/fake","needsPastedCode":true,"expiresAt":\#(soon),\#(ways),\#(free)}"#
    switch variant {
    case "claude":
      return card(signIn: claude, provider: "claude")
    case "devin":
      return card(signIn: #"{"provider":"devin","label":"Devin","kind":"url_paste","jobId":"j2","url":"https://example.com/sign-in/fake","needsPastedCode":true,"reason":"The sign-in page changed. Open it again.","expiresAt":\#(soon - 12 * 60_000),"charge":{"free":false,"sentence":"This Medium computer uses credits while it waits."}}"#, provider: "devin")
    case "device":
      return card(signIn: #"{"provider":"codex","label":"Codex","kind":"device","jobId":"j3","url":"https://example.com/device/fake","userCode":"FAKE-1234","expiresAt":\#(soon),\#(free)}"#, provider: "codex")
    case "api_key":
      return card(signIn: #"{"provider":"qwen","label":"Qwen","kind":"api_key","signInId":"qwen","reason":"Save your Qwen API key. \#(Brand.cloudName) keeps it for every cloud computer.",\#(free)}"#, provider: "qwen")
    case "old":
      return card(signIn: #"{"provider":"claude","label":"Claude","kind":"url_paste","jobId":"j1","url":"https://example.com/sign-in/fake","needsPastedCode":true}"#, provider: "claude")
    case "ended":
      return card(signIn: nil, provider: "claude", fields: #""state":"failed","error":"The sign-in wasn't done in time, so the chat didn't start.","endNote":"Nothing was charged for the wait.""#)
    case "checking":
      return step(claude, .checking)
    case "refused":
      return step(claude, .refused("That code didn't work. Open sign-in again and paste the new code."))
    case "accepted":
      return step(claude, .accepted)
    case "consent":
      // "Start with … instead" answered `free_models_consent`, and a fresh
      // account read says no yes yet: the step's own consent sheet.
      let account: CloudPhoneAccount? = try? JSONDecoder().decode(CloudPhoneAccount.self, from: Data(#"{"plan":"free","hours":{"includedMilli":600000,"usedMilli":0,"leftMilli":600000,"percentUsed":0,"state":"none"},"freeModels":{"modelIds":["opencode/ade-free/deepseek-v4.1-flash"],"available":true,"format":"below_reply"}}"#.utf8))
      AccountCloudStore.shared.seedPreview(access: nil, account: account)
      return step(claude, .idle, consentOpen: true)
    default:
      return nil
    }
  }

  /// The launch card, as the chat's page shows it.
  @MainActor
  private static func card(signIn: String?, provider: String, fields: String? = nil) -> AnyView {
    let stages = signIn == nil
      ? #"[{"id":"computer","status":"done"},{"id":"join","status":"done"},{"id":"clone","status":"done"},{"id":"agent","status":"failed"}]"#
      : #"[{"id":"computer","status":"done"},{"id":"join","status":"done"},{"id":"clone","status":"done"}]"#
    let state = fields ?? #""state":"waiting_for_sign_in","signIn":\#(signIn ?? "null")"#
    let record = #"{"launchId":"l_sign_in",\#(state),"projectOrigin":"github.com/octocat/hello-world","laneName":"Fix the README typo","instanceId":"i_sign_in","stages":\#(stages),"request":{"chat":{"provider":"\#(provider)","prompt":"Fix the README typo"}}}"#
    let entry = AccountCloudLaunchStore.Entry(
      launchId: "sign-in", origin: "github.com/octocat/hello-world", prompt: "Fix the README typo",
      provider: provider, modelId: nil, record: CloudNoComputerFixtureData.decode(record), startError: nil, body: nil
    )
    return AnyView(frame {
      WorkCloudLaunchSetupCard(entry: entry)
    }
    .task {
      AccountCloudLaunchStore.shared.seedPreview(catalog: CloudNoComputerFixtureData.catalog, catalogError: nil, entries: [entry])
    })
  }

  /// The step alone, after a code was sent.
  @MainActor
  private static func step(_ signIn: String, _ codeState: CloudSignInStepDetail.CodeState, consentOpen: Bool = false) -> AnyView {
    AnyView(frame {
      VStack(alignment: .leading, spacing: 10) {
        Label("Sign in to Claude to start the chat", systemImage: "person.badge.key")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(ADEColor.textPrimary)
        CloudSignInStepDetail(signIn: CloudNoComputerFixtureData.decode(signIn), instanceId: "i_sign_in", launchId: "l_sign_in", codeState: codeState, consentOpen: consentOpen)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .adeGlassCard(cornerRadius: 16, padding: 14)
    })
  }

  @MainActor
  private static func frame<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
    NavigationStack {
      ScrollView {
        content().padding(16)
      }
      .adeScreenBackground()
      .navigationTitle("New chat")
    }
  }
}

/// A cloud chat's real thread and composer (Work's fixture transcript) with
/// the messages ADE Cloud holds for it, as `WorkSessionDestinationView`
/// passes them: from the store, with the sign-in step above the composer.
private struct CloudChatHeldFixture: View {
  let queued: [CloudChatQueuedMessage]
  @ObservedObject private var store = AccountCloudStore.shared

  var body: some View {
    NavigationStack {
      chat
        .safeAreaInset(edge: .bottom, spacing: 0) {
          CloudQueueSignInSteps(accountMachineKey: "mk-cloud", chatId: "chat-1")
        }
        .adeScreenBackground()
        .navigationTitle("Fix flaky upload test")
        .navigationBarTitleDisplayMode(.inline)
    }
    .task {
      AccountCloudStore.shared.seedPreview(
        access: nil,
        account: nil,
        queued: [AccountCloudStore.chatKey(machineKey: "mk-cloud", chatId: "chat-1"): queued]
      )
    }
  }

  private var chat: WorkChatSessionView {
    var view = workPreviewChatSessionView()
    let messages = store.threadMessages(machineKey: "mk-cloud", chatId: "chat-1")
    if !messages.isEmpty {
      view.cloudHeld = WorkCloudHeldThread(
        messages: messages,
        onCancel: { _ in nil },
        onPutBack: { _ in },
        onDismiss: { _ in }
      )
    }
    return view
  }
}

/// A cloud chat with no cached row yet: the destination's connecting frame
/// with the messages ADE Cloud holds for it.
private struct CloudChatHeldConnectingFixture: View {
  let queued: [CloudChatQueuedMessage]
  @ObservedObject private var store = AccountCloudStore.shared

  var body: some View {
    let messages = store.threadMessages(machineKey: "mk-cloud", chatId: "chat-1")
    NavigationStack {
      WorkChatConnectingFrame(
        machineName: "\(Brand.cloudName)",
        held: messages.isEmpty ? nil : WorkCloudHeldThread(
          messages: messages,
          onCancel: { _ in nil },
          onPutBack: { _ in },
          onDismiss: { _ in }
        ),
        sessionId: "chat-1"
      )
      .navigationTitle("Fix flaky upload test")
      .navigationBarTitleDisplayMode(.inline)
    }
    .task {
      AccountCloudStore.shared.seedPreview(
        access: nil,
        account: nil,
        queued: [AccountCloudStore.chatKey(machineKey: "mk-cloud", chatId: "chat-1"): queued]
      )
    }
  }
}

/// A cloud lane's chat: the state lines at the top, stand-in transcript rows,
/// and a stand-in composer.
private struct CloudChatFixture: View {
  let state: CloudLaneState
  var deletingDays: Int?
  var deleted: CloudDeletedComputerFacts = .unknown
  /// The size picked in the line's menu when the fixture opens.
  var pickedSize: String?
  @ObservedObject private var store = AccountCloudStore.shared

  /// The four sizes, as a signed-in account's catalog lists them.
  private static let tiers: [CloudPhoneTier] = [
    CloudPhoneTier(id: "small", label: "Small", type: "default", cpu: 2, memoryGb: 4, multiplierMilli: 0, diskMaxGb: 12),
    CloudPhoneTier(id: "medium", label: "Medium", type: "default", cpu: 4, memoryGb: 8, multiplierMilli: 1000, diskMaxGb: 20),
    CloudPhoneTier(id: "large", label: "Large", type: "vm", cpu: 4, memoryGb: 8, multiplierMilli: 2500, diskMaxGb: 50),
    CloudPhoneTier(id: "xlarge", label: "X-Large", type: "vm", cpu: 4, memoryGb: 16, multiplierMilli: 4000, diskMaxGb: 100),
  ]

  /// The deleted line's size menu, on the real store, as `CloudLaneStateLines` passes it.
  private var sizePick: CloudNewComputerSizePick? {
    guard state == .deleted else { return nil }
    return CloudNewComputerSizePick(
      tiers: Self.tiers,
      picked: store.newComputerSizes["mk-cloud"],
      pick: { store.pickNewComputerSize(machineKey: "mk-cloud", sizeId: $0) },
      words: CloudBalanceWords(store.account)
    )
  }

  private var shownDeleted: CloudDeletedComputerFacts {
    var facts = deleted
    if let picked = store.newComputerSizes["mk-cloud"], let tier = Self.tiers.first(where: { $0.id == picked }) {
      facts.sizeLabel = tier.label
    }
    return facts
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          bubble("Fix the flaky upload test.", mine: true)
          bubble("The test waited on a fixed sleep. I replaced it with a wait on the upload event and ran it 50 times: no failure.", mine: false)
          bubble("Push it and open a PR.", mine: true)
          bubble("Pushed to fix-flaky-upload-test and opened PR #412.", mine: false)
        }
        .padding(16)
      }
      .safeAreaInset(edge: .top, spacing: 0) {
        CloudLaneStateLinesContent(state: state, deletingDays: deletingDays, deletingSizeLabel: cloudQueueSizeLabel(account: nil), deleted: shownDeleted, sizePick: sizePick)
      }
      .safeAreaInset(edge: .bottom, spacing: 0) {
        composer
      }
      .navigationTitle("Fix flaky upload test")
      .navigationBarTitleDisplayMode(.inline)
      .background(ADEColor.pageBackground.ignoresSafeArea())
    }
    .task {
      AccountCloudStore.shared.seedPreview(access: nil, account: nil)
      AccountCloudStore.shared.pickNewComputerSize(machineKey: "mk-cloud", sizeId: pickedSize)
    }
  }

  private func bubble(_ text: String, mine: Bool) -> some View {
    Text(text)
      .font(.body)
      .foregroundStyle(ADEColor.textPrimary)
      .padding(.horizontal, 12)
      .padding(.vertical, 8)
      .background(mine ? ADEColor.accent.opacity(0.14) : Color.clear, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
      .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
  }

  private var composer: some View {
    HStack {
      Text("Message")
        .foregroundStyle(ADEColor.textMuted)
      Spacer()
      Image(systemName: "arrow.up.circle.fill")
        .font(.system(size: 26))
        .foregroundStyle(ADEColor.accent)
    }
    .padding(.horizontal, 14)
    .frame(minHeight: 48)
    .workChatGlass(in: RoundedRectangle(cornerRadius: 22, style: .continuous))
    .padding(.horizontal, 12)
    .padding(.bottom, 8)
  }
}

/// The new-chat screen's machine row with ADE Cloud picked (no computer of
/// the person's own) and its footnote. A started chat opens its own page
/// (`CloudLaunchPageFixture`).
private struct CloudNewChatFixture: View {
  let refusal: String?

  private var options: [WorkNewChatMachineOption] {
    [
      WorkNewChatMachineOption(machineKey: "fleet-mini", name: "Mac mini", symbol: "macmini", isLive: false),
      WorkNewChatMachineOption(machineKey: ADECloudMachine.id, name: ADECloudMachine.name, symbol: ADECloudMachine.symbol, isLive: true, refusal: refusal),
    ]
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        Text("What should \(Brand.cloudName) work on?")
          .font(.title3.weight(.semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .frame(maxWidth: .infinity)
          .padding(.top, 48)
      }
      .safeAreaInset(edge: .bottom, spacing: 0) {
        VStack(spacing: 8) {
          HStack(spacing: 8) {
            WorkNewChatMachineDropdown(options: options, selected: options[1], onSelect: { _ in })
            Text("New lane")
              .font(.subheadline.weight(.medium))
              .padding(.horizontal, 12)
              .frame(minHeight: 34)
              .adeKitPill()
            Spacer(minLength: 0)
          }
          .padding(.horizontal, 10)
          Text(refusal ?? cloudDesktopSignInSentence(label: "Antigravity"))
            .font(.caption)
            .foregroundStyle(refusal != nil ? ADEColor.warning : ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 14)
          HStack {
            Text("Fix the README typo")
              .foregroundStyle(ADEColor.textPrimary)
            Spacer()
            Text("Gemini 3 Pro")
              .font(.caption.weight(.medium))
              .foregroundStyle(ADEColor.textSecondary)
          }
          .padding(.horizontal, 14)
          .frame(minHeight: 52)
          .workChatGlass(in: RoundedRectangle(cornerRadius: 22, style: .continuous))
          .padding(.horizontal, 12)
        }
        .padding(.bottom, 8)
      }
      .navigationTitle("New chat")
      .navigationBarTitleDisplayMode(.inline)
      .background(ADEColor.pageBackground.ignoresSafeArea())
    }
    .task {
      AccountCloudLaunchStore.shared.seedPreview(
        catalog: CloudNoComputerFixtureData.catalog,
        catalogError: nil,
        entries: []
      )
    }
  }
}

/// `duo-cloud-new-chat-free`: the real `WorkNewChatScreen` for an account
/// project, fed only the account server's answers a new person's phone reads
/// (the account state, `GET /cloud/models?freeModels=1`, `GET /cloud/sign-ins`).
private struct CloudFreeNewChatFixture: View {
  init() {
    let project = AccountProject(
      id: "ap_" + String(repeating: "f", count: 32), host: "github.com", repoId: nil,
      repoKey: "repo:github.com/demo-co/storefront", owner: "demo-co", name: "storefront",
      defaultBranch: "main", addedAt: 1_700_000_000_000, removedAt: nil, mergedInto: nil,
      aliases: ["repo:github.com/demo-co/storefront"], copies: []
    )
    AccountProjectStore.shared.seedPreview(projects: [project], display: [:], phase: .ready, lastSuccessAt: Date())
    SyncMenuSafePublisher.shared.service.openAccountProjectScope(project.id)
    let account: CloudPhoneAccount? = try? JSONDecoder().decode(CloudPhoneAccount.self, from: Data(#"{"plan":"free","hours":{"includedMilli":600000,"usedMilli":0,"leftMilli":600000,"percentUsed":0,"state":"none"},"freeModels":{"modelIds":["opencode/ade-free/deepseek-v4.1-flash","opencode/ade-free/glm-5.3-flash"],"available":true,"consent":null,"format":"below_reply"}}"#.utf8))
    AccountCloudStore.shared.seedPreview(access: nil, account: account)
    AccountCloudLaunchStore.shared.seedPreview(catalog: CloudNoComputerFixtureData.freeCatalog, catalogError: nil, entries: [])
    AccountCloudLaunchStore.shared.noteAccountSignIns(CloudNoComputerFixtureData.decode(#"""
    {"signIns":[{"id":"anthropic","label":"Anthropic API key","providers":["claude"],"method":"key","keyName":"API key","keyUrl":null,"saved":false,"savedAt":null}],
     "claudePasses":0,"unknown":false,"carried":{"claude":false,"codex":false,"antigravity":false},"carriedOn":{"enabled":true,"providers":{}}}
    """#), readAt: AccountCloudLaunchStore.shared.signInsStamp())
  }

  var body: some View {
    NavigationStack {
      WorkNewChatScreen(
        lanes: [],
        preferredLaneId: nil,
        activeProjectId: nil,
        activeProjectRootPath: nil,
        onStarted: { _, _, _, _, _ in },
        onCliStarted: { _ in },
        onRefreshLanes: {},
        onCloudLaunchStarted: { _ in }
      )
    }
  }
}

/// The models ADE Cloud runs, with a provider that signs in on the desktop.
private struct CloudModelsFixture: View {
  var body: some View {
    ADEColor.pageBackground.ignoresSafeArea()
      .sheet(isPresented: .constant(true)) {
        WorkModelPickerSheet(
          currentModelId: "anthropic/claude-sonnet-4-5",
          currentProvider: "claude",
          isBusy: false,
          cloudCatalog: CloudNoComputerFixtureData.catalog
        ) { _, _, _, _ in }
      }
      .task {
        AccountCloudLaunchStore.shared.seedPreview(catalog: CloudNoComputerFixtureData.catalog, catalogError: nil, entries: [])
      }
  }
}

/// The Lanes tab's machine chips: every cloud lane's computer under one
/// "ADE Cloud" chip, picked.
private struct CloudLanesFixture: View {
  @State private var selected = "cloud"

  var body: some View {
    NavigationStack {
      List {
        Section {
          ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 7) {
              LaneMachineFilterChip(title: "All", symbol: "square.stack.3d.up", liveDot: nil, selected: selected == "all") { selected = "all" }
              LaneMachineFilterChip(title: "Mac mini", symbol: "macmini", liveDot: false, selected: selected == "mini") { selected = "mini" }
              LaneMachineFilterChip(title: ADECloudMachine.name, symbol: ADECloudMachine.symbol, liveDot: true, selected: selected == "cloud") { selected = "cloud" }
            }
          }
        }
        Section {
          ForEach(["Fix flaky upload test", "Update the changelog", "Try the new parser"], id: \.self) { name in
            Text(name).foregroundStyle(ADEColor.textPrimary)
          }
        }
      }
      .navigationTitle("Lanes")
    }
  }
}
/// The page a chat started on ADE Cloud opens: the message as a bubble, then
/// the setup steps, as a chat starting in a new lane of your own shows.
private struct CloudLaunchPageFixture: View {
  let state: String

  var body: some View {
    NavigationStack {
      WorkCloudLaunchPendingScreen(launchId: state, onChatReady: { _, _ in .notListed })
    }
    .task {
      AccountCloudLaunchStore.shared.seedPreview(
        catalog: CloudNoComputerFixtureData.catalog,
        catalogError: nil,
        entries: [CloudNoComputerFixtureData.launch(state, prompt: "Yo so look at this app, I wanna make a better and free version of photo roulette. Right now the UI is too busy; make the game screen simpler.")]
      )
    }
  }
}

/// A kept lane's "New computer" on Lanes: the same setup card as a chat
/// launch's page, with the lane's steps (one making, one ready).
private struct CloudLaneLaunchCardFixture: View {
  @ObservedObject private var launches = AccountCloudLaunchStore.shared

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(spacing: 14) {
          ForEach(launches.entries) { entry in
            WorkCloudLaunchSetupCard(entry: entry)
          }
        }
        .padding(16)
      }
      .adeScreenBackground()
      .navigationTitle("Lanes")
    }
    .task {
      AccountCloudLaunchStore.shared.seedPreview(
        catalog: CloudNoComputerFixtureData.catalog,
        catalogError: nil,
        entries: [Self.lane("making"), Self.lane("running")]
      )
    }
  }

  private static func lane(_ state: String) -> AccountCloudLaunchStore.Entry {
    let stages = state == "making"
      ? #"[{"id":"computer","status":"done"},{"id":"join","status":"done"},{"id":"clone","status":"running"}]"#
      : #"[{"id":"computer","status":"done"},{"id":"join","status":"done"},{"id":"clone","status":"done"}]"#
    let record = #"{"launchId":"lane_\#(state)","kind":"lane","state":"\#(state)","projectOrigin":"github.com/octocat/hello-world","laneName":"Fix flaky upload test","instanceId":"i_lane_\#(state)","stages":\#(stages)}"#
    return AccountCloudLaunchStore.Entry(
      launchId: "lane_\(state)",
      origin: "github.com/octocat/hello-world",
      prompt: "",
      record: CloudNoComputerFixtureData.decode(record),
      kind: "lane",
      laneName: "Fix flaky upload test"
    )
  }
}

/// Work's list with chats starting on ADE Cloud: one launch row each, the
/// same row size as the chats under it.
private struct CloudLaunchRowsFixture: View {
  @ObservedObject private var launches = AccountCloudLaunchStore.shared

  var body: some View {
    NavigationStack {
      List {
        ForEach(launches.entries) { entry in
          WorkCloudLaunchRow(entry: entry, onOpen: {})
            .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
        }
      }
      .listStyle(.plain)
      .scrollContentBackground(.hidden)
      .background(ADEColor.pageBackground.ignoresSafeArea())
      .navigationTitle("Work")
    }
    .task {
      AccountCloudLaunchStore.shared.seedPreview(
        catalog: CloudNoComputerFixtureData.catalog,
        catalogError: nil,
        entries: [
          CloudNoComputerFixtureData.launch("making", prompt: "Make the game screen simpler"),
          CloudNoComputerFixtureData.launch("waiting", prompt: "Yo so look at this app, I wanna make a better and free version of photo roulette."),
          CloudNoComputerFixtureData.launch("failed", prompt: "Add a leaderboard"),
        ]
      )
    }
  }
}
#endif
