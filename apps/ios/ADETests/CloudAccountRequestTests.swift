import XCTest
@testable import ADE

/// Account server request bodies the phone must get exactly right, through
/// the public client calls:
/// - Pricing v3's proofs (`CloudAdSentRequest`, `CloudSponsoredAdRequest` in
///   the account server's `contract.ts`). Both apps ignore the answer, so a
///   body the server can't read fails with nothing on screen and the computer
///   or the cloud iPhone stays at the full price.
/// - The first provider sign-in of a cloud start: the code and "Start with …
///   instead" are account calls by the launch's ids, with no pin, so they
///   reach the launch whichever machine the phone is bound to. A refused code
///   must read as refused, never "Code sent".
/// - The setup steps of a launch that ended: a cancelled one shows no failed step.
/// - "Delete anyway" on a computer the idle cleanup kept (ADE-223): it must
///   keep the lane (the server takes its branch from its own row), or the
///   lane and its chats are lost with the computer.
/// - A start at 0 credits: the phone must send it while a Small still runs
///   free (Pricing v3), and refuse it before any call otherwise, so a refusal
///   never hides a free Small and a paid size never starts against no credits.
/// - The cloud iPhone a chat holds: its proof names the live phone from the
///   chat's own phone status, also when the account read predates the phone,
///   or the phone stays at the full price with ads on.
/// - A live cloud iPhone whose computer doesn't answer: the sheet reads it and
///   stops it by its id on the account server, or it bills with no Stop.
/// - The computer list: one list that leaves a computer out never forgets it
///   (the server's list can answer empty for a few seconds); only its own read
///   answering 404 or deleted does, or the phone drops its pairing and lanes.
final class CloudAccountRequestTests: XCTestCase {
  private struct Case {
    let name: String
    let path: String
    let answer: String
    let call: (CloudServerClient) async throws -> Void
    /// The keys the server reads, as JSON values (`NSNull` is an explicit null).
    let expected: [String: Any]
    /// Keys that must not be sent at all (an absent optional, not a null).
    let absent: [String]
  }

  private static let turn = CloudSponsoredTurn(
    turnId: "turn-1",
    finishedAt: nil,
    messages: [CloudSponsoredMessage(role: "user", content: "fix the build"), CloudSponsoredMessage(role: "assistant", content: "done")]
  )
  private static let device = CloudSponsoredDevice(type: "mobile", os: "ios", osVersion: "27.0", ua: "DAEX-iOS/1", tracking: nil)

  func testAccountCallBodiesMatchTheServerContract() async throws {
    let cases: [Case] = [
      Case(
        name: "sent: a chat on a cloud computer",
        path: "/cloud/sponsored/sent",
        answer: #"{"counted":true}"#,
        call: { try await $0.sponsoredSent(instanceId: "inst-1", phoneId: nil, chatId: "chat-1", messageId: "msg-1") },
        expected: ["instanceId": "inst-1", "chatId": "chat-1", "messageId": "msg-1"],
        absent: ["phoneId"]
      ),
      Case(
        name: "sent: a chat on the person's own computer holding the cloud iPhone",
        path: "/cloud/sponsored/sent",
        answer: #"{"counted":true}"#,
        call: { try await $0.sponsoredSent(instanceId: nil, phoneId: "phone-1", chatId: "chat-2", messageId: "msg-2") },
        expected: ["instanceId": NSNull(), "phoneId": "phone-1", "chatId": "chat-2", "messageId": "msg-2"],
        absent: []
      ),
      Case(
        name: "ad: a chat holding the cloud iPhone",
        path: "/cloud/sponsored/ad",
        answer: #"{"ad":null,"reason":"no_fill"}"#,
        call: { _ = try await $0.sponsoredAd(instanceId: nil, phoneId: "phone-1", chatId: "chat-2", turn: Self.turn, device: Self.device, format: .belowReply) },
        expected: [
          "instanceId": NSNull(), "phoneId": "phone-1", "chatId": "chat-2", "turnId": "turn-1", "format": "below_reply",
          "messages": [["role": "user", "content": "fix the build"], ["role": "assistant", "content": "done"]],
        ],
        absent: []
      ),
      Case(
        name: "sign-in: a code for the launch's computer and job, refused",
        path: "/cloud/instances/inst-4/sign-ins/job-7/code",
        answer: #"{"state":"pending","verdict":"refused","reason":"That code didn't work. Open sign-in again and paste the new code."}"#,
        call: {
          let outcome = try await $0.sendSignInCode(instanceId: "inst-4", jobId: "job-7", code: "FAKE-CODE")
          XCTAssertEqual(outcome, .refused("That code didn't work. Open sign-in again and paste the new code."))
        },
        expected: ["code": "FAKE-CODE"],
        absent: []
      ),
      Case(
        name: "sign-in: start with the free model instead",
        path: "/cloud/launches/launch-3/free-model",
        answer: #"{"launchId":"launch-3","state":"waiting_for_sign_in"}"#,
        call: { _ = try await $0.startLaunchOnFreeModel("launch-3") },
        expected: [:],
        absent: ["pin", "machineKey"]
      ),
    ]

    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [CloudAccountStubProtocol.self]
    var client = CloudServerClient(baseURL: URL(string: "https://account.test")!, token: "token")
    client.session = URLSession(configuration: configuration)
    defer { CloudAccountStubProtocol.reset() }

    for item in cases {
      CloudAccountStubProtocol.reset()
      CloudAccountStubProtocol.answer = Data(item.answer.utf8)
      try await item.call(client)

      let request = try XCTUnwrap(CloudAccountStubProtocol.request, item.name)
      XCTAssertEqual(request.httpMethod, "POST", item.name)
      XCTAssertEqual(request.url?.host, "account.test", item.name)
      XCTAssertEqual(request.url?.path, item.path, item.name)
      XCTAssertEqual(request.value(forHTTPHeaderField: "X-ADE-Pricing"), "3", item.name)
      let body = try XCTUnwrap(CloudAccountStubProtocol.body, item.name)
      let json = try XCTUnwrap(try JSONSerialization.jsonObject(with: body) as? [String: Any], item.name)
      for (key, value) in item.expected {
        let sent = try XCTUnwrap(json[key], "\(item.name): \(key) missing")
        XCTAssertEqual(sent as? NSObject, value as? NSObject, "\(item.name): \(key)")
      }
      for key in item.absent {
        XCTAssertNil(json[key], "\(item.name): \(key) must be left out")
      }
    }
  }
}

extension CloudAccountRequestTests {
  /// A poll reuses one client: after one 401 and a refresh, the next request
  /// sends the fresh token, never the expired one again.
  func testARefreshedTokenServesTheClientsNextRequests() async throws {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [CloudAccountStubProtocol.self]
    defer { CloudAccountStubProtocol.reset() }
    CloudAccountStubProtocol.reset()
    CloudAccountStubProtocol.expiredBearer = "expired"
    CloudAccountStubProtocol.answer = Data(#"{"data":[]}"#.utf8)
    let refreshes = LockedCounter()
    let client = CloudServerClient(
      baseURL: URL(string: "https://account.test")!,
      token: "expired",
      refreshToken: { refreshes.increment(); return "fresh" },
      session: URLSession(configuration: configuration)
    )

    _ = try await client.instances()
    let poll = client
    _ = try await poll.instances()

    XCTAssertEqual(CloudAccountStubProtocol.bearers, ["Bearer expired", "Bearer fresh", "Bearer fresh"])
    XCTAssertEqual(refreshes.value, 1)
  }

  func testDeleteAnywayKeepsTheLaneWithNoBranch() async throws {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [CloudAccountStubProtocol.self]
    var client = CloudServerClient(baseURL: URL(string: "https://account.test")!, token: "token")
    client.session = URLSession(configuration: configuration)
    CloudAccountStubProtocol.reset()
    defer { CloudAccountStubProtocol.reset() }
    // The delete answers 200; the read after it answers 404: the computer is gone.
    CloudAccountStubProtocol.goneOnRead = true

    let gone = try await client.deleteInstanceConfirmed("inst-9", keepLane: true)

    XCTAssertTrue(gone)
    let request = try XCTUnwrap(CloudAccountStubProtocol.deleteRequest)
    XCTAssertEqual(request.httpMethod, "DELETE")
    XCTAssertEqual(request.url?.path, "/cloud/instances/inst-9")
    let body = try XCTUnwrap(CloudAccountStubProtocol.deleteBody)
    let json = try XCTUnwrap(try JSONSerialization.jsonObject(with: body) as? NSDictionary)
    XCTAssertEqual(json, ["reason": "freed", "keepLane": ["branchRef": NSNull()]] as NSDictionary)
  }

  /// A live phone whose computer doesn't answer (EXTRA-19): the sheet reads it and stops it
  /// on the account server, no machine. The read must see the live phone, and the stop must
  /// name it, so a phone another machine started since is never stopped.
  func testAStrandedPhoneIsReadAndStoppedOnTheAccountServer() async throws {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [CloudAccountStubProtocol.self]
    var client = CloudServerClient(baseURL: URL(string: "https://account.test")!, token: "token")
    client.session = URLSession(configuration: configuration)
    CloudAccountStubProtocol.reset()
    defer { CloudAccountStubProtocol.reset() }

    CloudAccountStubProtocol.answer = Data(#"{"access":"on","minutes":{"included":1000,"used":5,"left":995},"phone":{"provider":"nomac","id":"ses_1","state":"ready","device":"iphone","readyAt":1,"queueUntil":null,"endReason":null,"stopNotice":null},"recent":[]}"#.utf8)
    let state = try await client.phoneState()
    XCTAssertTrue(state.isReady)
    XCTAssertEqual(state.phone?.id, "ses_1")
    XCTAssertEqual(CloudAccountStubProtocol.request?.httpMethod, "GET")
    XCTAssertEqual(CloudAccountStubProtocol.request?.url?.path, "/cloud/phone")

    CloudAccountStubProtocol.answer = Data(#"{"ok":true,"stopped":true}"#.utf8)
    let stopped = try await client.stopPhone(phoneId: "ses_1")
    XCTAssertTrue(stopped)
    let stop = try XCTUnwrap(CloudAccountStubProtocol.deleteRequest)
    XCTAssertEqual(stop.url?.path, "/cloud/phone")
    XCTAssertEqual(URLComponents(url: try XCTUnwrap(stop.url), resolvingAgainstBaseURL: false)?.queryItems, [URLQueryItem(name: "phoneId", value: "ses_1")])
  }
}

extension CloudAccountRequestTests {
  /// The launch gate: "ready" only with a saved pairing, a pin, a live link
  /// that reaches the launch's own computer and the chat listed in the tabs'
  /// project; each other end is a named outcome. A computer the person
  /// focused rides its own link: no pairing or pin, the same outcomes.
  func testTheLaunchGateOpensOnlyAListedChatOnItsOwnComputer() {
    let project = CloudLaunchProjectRef(accountProjectId: "proj-1", name: "web")
    func look(_ change: (inout CloudLaunchGateLook) -> Void) -> CloudLaunchGateLook {
      var look = CloudLaunchGateLook(paired: true, pinned: true, live: true, reachesAccountKey: true, chatListed: true,
                                     chatInLiveRoster: true, tabsShowLaunchProject: true, launchProject: project)
      change(&look)
      return look
    }
    let cases: [(name: String, look: CloudLaunchGateLook, connectTimedOut: Bool, listTimedOut: Bool, expected: CloudLaunchGateStep)] = [
      ("listed on its own computer", look { _ in }, false, false, .done(.ready)),
      ("a lane launch has no chat to list", look { $0.chatListed = nil }, false, false, .done(.ready)),
      ("another live computer shares its id", look { $0.sharesFleetKey = true }, false, false, .done(.answersAsAnother)),
      ("live never counts after a failed pairing", look { $0.pairingFailure = "Not reachable." }, false, false,
       .done(.pairingFailed("Not reachable."))),
      ("no pairing yet: pair", look { $0.paired = false; $0.pinned = false; $0.live = false }, false, false, .pair),
      ("no pairing in time", look { $0.paired = false; $0.pinned = false; $0.live = false }, true, false, .done(.notAnswering)),
      ("paired, not kept connected: pin", look { $0.pinned = false }, false, false, .pin),
      ("pinned, link not live: wait", look { $0.live = false; $0.reachesAccountKey = false }, false, false, .waitForLink),
      ("link not live in time", look { $0.live = false; $0.reachesAccountKey = false }, true, false, .done(.notAnswering)),
      ("the link reached another computer", look { $0.reachesAccountKey = false }, false, false, .done(.answersAsAnother)),
      ("not listed yet: wait", look { $0.chatListed = false; $0.chatInLiveRoster = false }, false, false, .waitForList),
      ("listed only in the saved rows, before the live roster: wait", look { $0.chatInLiveRoster = false }, false, false, .waitForList),
      ("listed only in the saved rows in time: not listed", look { $0.chatInLiveRoster = false }, false, true, .done(.notListed)),
      ("not listed in time", look { $0.chatListed = false }, false, true, .done(.notListed)),
      ("the tabs show another project", look { $0.chatListed = false; $0.tabsShowLaunchProject = false }, false, false,
       .done(.otherProject(project))),
      ("the chat's project is unknown: wait", look { $0.chatListed = false; $0.tabsShowLaunchProject = nil }, false, false, .waitForList),
      ("focused: no pairing or pin, wait for its own link",
       look { $0.focused = true; $0.paired = false; $0.pinned = false; $0.live = false; $0.reachesAccountKey = false }, false, false, .waitForLink),
      ("focused: its own link not live in time",
       look { $0.focused = true; $0.paired = false; $0.pinned = false; $0.live = false; $0.reachesAccountKey = false }, true, false,
       .done(.notAnswering)),
      ("focused: listed in its open project", look { $0.focused = true; $0.paired = false; $0.pinned = false }, false, false, .done(.ready)),
      ("focused: its link reached another computer", look { $0.focused = true; $0.reachesAccountKey = false }, false, false,
       .done(.answersAsAnother)),
      ("focused: its open project is another one, never a silent switch",
       look { $0.focused = true; $0.chatListed = false; $0.tabsShowLaunchProject = false }, false, false, .done(.otherProject(project))),
    ]
    for c in cases {
      XCTAssertEqual(CloudLaunchGate.next(c.look, connectTimedOut: c.connectTimedOut, listTimedOut: c.listTimedOut), c.expected, c.name)
    }
  }
}

extension CloudAccountRequestTests {
  /// The setup card of a launch that ended: a cancel is the person's choice,
  /// never a failed step, and nothing still runs. A failure shows on its step.
  /// The computer's boot reports `sign_in`; an `agent` stage comes from its
  /// brain, which has the launch, so the sign-in is behind it (as desktop).
  func testSetupStepsOfAnEndedLaunch() throws {
    let booted = #"{"id":"computer","status":"done"},{"id":"join","status":"done"},{"id":"clone","status":"done"}"#
    let cases: [(name: String, state: String, stages: String, expected: CloudSetupStepStates)] = [
      ("cancelled in the sign-in step: no failed step, no running step", "cancelled",
       #"[\#(booted),{"id":"sign_in","status":"running"}]"#,
       CloudSetupStepStates(computer: .done, repo: .done, signIn: .todo, send: .todo)),
      ("cancelled once the computer's brain had it: the sign-in is done, nothing failed", "cancelled",
       #"[\#(booted),{"id":"agent","status":"pending"}]"#,
       CloudSetupStepStates(computer: .done, repo: .done, signIn: .done, send: .todo)),
      ("cancelled while cloning: the clone reads as not done", "cancelled",
       #"[{"id":"computer","status":"done"},{"id":"join","status":"done"},{"id":"clone","status":"running"}]"#,
       CloudSetupStepStates(computer: .done, repo: .todo, signIn: .todo, send: .todo)),
      ("failed in the sign-in step: the sign-in failed", "failed",
       #"[\#(booted),{"id":"sign_in","status":"failed"}]"#,
       CloudSetupStepStates(computer: .done, repo: .done, signIn: .failed, send: .todo)),
      ("failed once the computer's brain had it: the send failed, never the sign-in", "failed",
       #"[\#(booted),{"id":"agent","status":"pending"}]"#,
       CloudSetupStepStates(computer: .done, repo: .done, signIn: .done, send: .failed)),
    ]
    for c in cases {
      let json = #"{"launchId":"launch-1","state":"\#(c.state)","stages":\#(c.stages)}"#
      let record = try JSONDecoder().decode(CloudLaunchRecord.self, from: Data(json.utf8))
      XCTAssertEqual(cloudSetupStepStates(record), c.expected, c.name)
    }
  }
}

extension CloudAccountRequestTests {
  /// What the phone does with a start at 0 credits before any call: send it
  /// (nil) or refuse it, saying so when turning ads on would let a Small run.
  func testStartAtZeroCreditsGoesOutOnlyWhenASmallStillRuns() throws {
    let refused = "This account has no DAEX Cloud credits left this period. Your lanes and chats stay readable."
    let adsOn = #""pricing":{"creditScale":1,"ads":{"available":true,"on":true,"startsOn":true,"noticeSeen":true,"discountPct":20,"windowMinutes":60}}"#
    let adsOff = #""pricing":{"creditScale":1,"ads":{"available":true,"on":false,"startsOn":true,"noticeSeen":true,"discountPct":20,"windowMinutes":60}}"#
    let cases: [(name: String, plan: String, pricing: String?, size: CloudStartSize, expected: String?)] = [
      ("Free, 0 credits, ads on: the Small goes out", #""plan":"free""#, adsOn, .unknown, nil),
      ("Free, 0 credits, ads off: refused, and ads would let a Small run", #""plan":"free""#, adsOff, .unknown, "You're out of DAEX Cloud credits for this period. With ads on, Small computers keep working."),
      ("Free, 0 credits, ads off, a Mac: refused; ads don't help a Mac", #""plan":"free""#, adsOff, .usesCredits, refused),
      ("Pro, 0 credits: Small never uses credits, goes out", #""plan":"paid","planId":"pro""#, adsOff, .small, nil),
      ("Pro, 0 credits, a Mac: refused", #""plan":"paid","planId":"pro""#, adsOn, .usesCredits, refused),
      ("no pricing in the answer: today's refusal", #""plan":"paid","planId":"pro""#, nil, .unknown, refused),
      (
        "Free, refused free plan, ads on: refused, with no ads way-out and no plan to pick",
        #""plan":"free","freePlan":{"state":"refused"}"#, adsOn, .unknown,
        "You're out of DAEX Cloud credits for this period. This computer already used another account's free credits, so this account has no free plan on it. Use DAEX on a computer of your own to get this account's free credits back."
      ),
    ]
    for c in cases {
      let json = #"{\#(c.plan),"hours":{"includedMilli":5000,"leftMilli":0,"usedMilli":5000,"state":"zero"},"credits":{"phoneMilliPerMinute":1000}\#(c.pricing.map { "," + $0 } ?? "")}"#
      let account = try JSONDecoder().decode(CloudPhoneAccount.self, from: Data(json.utf8))
      XCTAssertEqual(cloudOutOfCreditsRefusal(account, size: c.size), c.expected, c.name)
    }
  }
}

extension CloudAccountRequestTests {
  /// What a new computer list leaves the phone with, by each computer's own read.
  func testAListWithoutAComputerKeepsItUntilItsOwnReadSaysGone() async {
    func box(_ id: String, _ status: String = "asleep") -> CloudServerInstance {
      CloudServerInstance(id: id, name: id, status: status, pastDue: false, metadata: ["ade_machine_key": "key-\(id)"])
    }
    let cases: [(name: String, listed: [CloudServerInstance], read: CloudInstanceOwnRead?, expected: [String: String])] = [
      ("listed: kept as the list says", [box("a", "running")], nil, ["a": "running"]),
      ("left out, its own read finds it: kept, fresh", [], .found(box("a", "running")), ["a": "running"]),
      ("left out, its own read fails: kept as it was", [], .unknown, ["a": "asleep"]),
      ("left out, its own read answers 404: forgotten", [], .gone, [:]),
      ("left out, its own read answers deleted: forgotten", [], .found(box("a", "deleted")), [:]),
      ("listed as deleted: forgotten", [box("a", "deleted")], nil, [:]),
    ]
    for c in cases {
      var reads: [String] = []
      let kept = await cloudInstancesAfterList(previous: [box("a")], listed: c.listed) { id in
        reads.append(id)
        return c.read ?? .unknown
      }
      XCTAssertEqual(Dictionary(uniqueKeysWithValues: kept.map { ($0.id, $0.status) }), c.expected, c.name)
      XCTAssertEqual(reads, c.read == nil ? [] : ["a"], "\(c.name): reads only a computer the list left out")
    }
  }
}

extension CloudAccountRequestTests {
  /// Which phone a chat's proof names, from the chat's own phone status.
  func testAChatHoldingALivePhoneNamesItEvenWithAStaleAccountRead() async throws {
    func status(_ phone: String?, state: String = "ready", heldBy chat: String? = "chat-2") throws -> CloudIphoneStatus {
      let phoneJSON = phone.map { #","phone":{"id":"\#($0)","state":"\#(state)","device":"iphone"}"# } ?? ""
      let chatJSON = chat.map { #","chatSessionId":"\#($0)""# } ?? ""
      let json = #"{"access":"on","capabilities":[],"supported":true\#(phoneJSON)\#(chatJSON)}"#
      return try JSONDecoder().decode(CloudIphoneStatus.self, from: Data(json.utf8))
    }
    let cases: [(name: String, named: String?, phoneOn: Bool, status: CloudIphoneStatus?, reads: Bool, expected: String?)] = [
      ("a live phone with a stale account read: the proof carries the phoneId", nil, true, try status("phone-1"), true, "phone-1"),
      ("the account read names it: the proof carries it", "phone-1", true, try status("phone-1"), true, "phone-1"),
      ("another chat holds it: no phoneId", nil, true, try status("phone-1", heldBy: "chat-9"), true, nil),
      ("it ended: no phoneId", "phone-1", true, try status("phone-1", state: "ended"), true, nil),
      ("no phone: no phoneId", nil, true, try status(nil, heldBy: nil), true, nil),
      ("the status read failed: no phoneId", nil, true, nil, true, nil),
      ("no iPhone on the account and none named: no read", nil, false, try status("phone-1"), false, nil),
    ]
    for c in cases {
      var read = false
      let held = await cloudHeldPhoneId(sessionId: "chat-2", named: c.named, phoneOn: c.phoneOn) {
        read = true
        return c.status
      }
      XCTAssertEqual(held, c.expected, c.name)
      XCTAssertEqual(read, c.reads, "\(c.name): reads the status only while a phone can be live")
    }
  }
}

/// Records the one request and answers 200 with the case's body.
private final class CloudAccountStubProtocol: URLProtocol {
  nonisolated(unsafe) static var request: URLRequest?
  nonisolated(unsafe) static var body: Data?
  nonisolated(unsafe) static var answer = Data("{}".utf8)
  /// A GET answers 404 (a deleted computer); the DELETE before it is kept apart.
  nonisolated(unsafe) static var goneOnRead = false
  nonisolated(unsafe) static var deleteRequest: URLRequest?
  nonisolated(unsafe) static var deleteBody: Data?
  /// A request with this bearer answers 401 (an expired sign-in token).
  nonisolated(unsafe) static var expiredBearer: String?
  /// Every request's Authorization header, in order.
  nonisolated(unsafe) static var bearers: [String] = []

  static func reset() {
    expiredBearer = nil
    bearers = []
    request = nil
    body = nil
    answer = Data("{}".utf8)
    goneOnRead = false
    deleteRequest = nil
    deleteBody = nil
  }

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

  override func startLoading() {
    let body = request.httpBody ?? request.httpBodyStream.map(Self.read)
    if request.httpMethod == "DELETE" {
      Self.deleteRequest = request
      Self.deleteBody = body
    } else {
      Self.request = request
      Self.body = body
    }
    let bearer = request.value(forHTTPHeaderField: "Authorization") ?? ""
    Self.bearers.append(bearer)
    let expired = Self.expiredBearer.map { bearer == "Bearer \($0)" } ?? false
    let status = expired ? 401 : Self.goneOnRead && request.httpMethod == "GET" ? 404 : 200
    let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocol(self, didLoad: Self.answer)
    client?.urlProtocolDidFinishLoading(self)
  }

  override func stopLoading() {}

  private static func read(_ stream: InputStream) -> Data {
    stream.open()
    defer { stream.close() }
    var data = Data()
    var buffer = [UInt8](repeating: 0, count: 4096)
    while stream.hasBytesAvailable {
      let count = stream.read(&buffer, maxLength: buffer.count)
      guard count > 0 else { break }
      data.append(buffer, count: count)
    }
    return data
  }
}

extension CloudAccountRequestTests {
  /// The lane list after a lane's computer changes: a lane a new computer
  /// took is not "Computer deleted", and the DAEX Cloud picker keeps the
  /// focused cloud computer's lanes when it sleeps.
  func testTheLaneListFollowsTheComputerThatHoldsTheLane() throws {
    let saved = ADECloudMachine.savedFleetKeyPrefix + "old-key"
    func box(laneId: String) -> CloudServerInstance {
      // A new computer that has not joined the account yet: no machine key.
      CloudServerInstance(id: "new", name: "new", status: "sleeping", pastDue: false, metadata: ["ade_lane_id": laneId])
    }
    let deletedCases: [(name: String, laneId: String, instances: [CloudServerInstance], expected: Bool)] = [
      ("deleted computer, no computer holds the lane", workRemoteLaneId(machineKey: saved, laneId: "say"), [], true),
      ("deleted computer, a new computer took the lane", workRemoteLaneId(machineKey: saved, laneId: "say"), [box(laneId: "say")], false),
      ("deleted computer, a new computer holds another lane", workRemoteLaneId(machineKey: saved, laneId: "say"), [box(laneId: "other")], true),
      ("a live computer's lane", workRemoteLaneId(machineKey: "machine:abc", laneId: "say"), [], false),
    ]
    for c in deletedCases {
      XCTAssertEqual(cloudLaneComputerDeleted(laneId: c.laneId, instances: c.instances), c.expected, c.name)
    }

    // The chat header of a deleted computer's chat follows the new computer
    // a message made for its lane (coming up), and reads deleted otherwise.
    func row(machineKey: String, laneId: String) throws -> CloudSavedChatRow {
      try JSONDecoder().decode(CloudSavedChatRow.self, from: Data(#"{"machineKey":"\#(machineKey)","chatId":"c","laneId":"\#(laneId)"}"#.utf8))
    }
    let chats = [try row(machineKey: "Old-Key", laneId: "say"), try row(machineKey: "other-key", laneId: "other")]
    let gone = CloudServerInstance(id: "gone", name: nil, status: "deleted", pastDue: false, metadata: ["ade_lane_id": "say"])
    let replacementCases: [(name: String, instances: [CloudServerInstance], expected: String?)] = [
      ("no computer holds the lane", [], nil),
      ("a new computer took the lane", [box(laneId: "say")], "new"),
      ("a new computer holds another computer's lane", [box(laneId: "other")], nil),
      ("the lane's computer is gone", [gone], nil),
    ]
    for c in replacementCases {
      XCTAssertEqual(cloudLaneReplacementInstance(savedAccountKey: "old-key", chats: chats, instances: c.instances)?.id, c.expected, c.name)
    }

    // A follow stops reading the computer list once the start settled: on, or ended without it.
    func state(_ status: String, joined: Bool = true) -> CloudServerInstance {
      CloudServerInstance(id: "c", name: nil, status: status, pastDue: false, metadata: joined ? ["ade_machine_key": "new-key"] : [:])
    }
    let settledCases: [(name: String, box: CloudServerInstance?, sawComingUp: Bool, expected: Bool)] = [
      ("no computer yet", nil, false, false),
      ("asleep, before the wake starts", state("sleeping"), false, false),
      ("starting (a Mac's minutes)", state("starting"), true, false),
      ("on and joined", state("running"), true, true),
      ("running but not joined yet: the chat hasn't moved", state("running", joined: false), false, false),
      ("asleep again after starting: the start failed", state("sleeping"), true, true),
      ("deleted", state("deleted"), false, true),
    ]
    for c in settledCases {
      XCTAssertEqual(cloudFollowSettled(c.box, sawComingUp: c.sawComingUp), c.expected, c.name)
    }
    // A computer that joined after the account's machine list was read makes the phone read that list again.
    XCTAssertEqual(cloudJoinedMachineKeys([state("running"), state("deleted")], accountMachineKeys: []), ["new-key"])
    XCTAssertEqual(cloudJoinedMachineKeys([state("running")], accountMachineKeys: ["NEW-KEY"]), [])

    // The open chat moves to that computer once it lists the chat (same chat id, its own project).
    func chat(_ machineKey: String, project: String? = "p-new") throws -> CloudSavedChatRow {
      let projectField = project.map { #","projectId":"\#($0)","projectRoot":"/w/r""# } ?? ""
      return try JSONDecoder().decode(CloudSavedChatRow.self, from: Data(#"{"machineKey":"\#(machineKey)","chatId":"c"\#(projectField)}"#.utf8))
    }
    let devices = ["new-key": "dev-new"]
    let movedCases: [(name: String, chats: [CloudSavedChatRow], expected: String?)] = [
      ("still under the deleted computer", [try chat("Old-Key")], nil),
      ("under both while it moves: it stays until the old copy is gone", [try chat("Old-Key"), try chat("new-key")], nil),
      ("listed under the joined computer", [try chat("New-Key")], "dev-new"),
      ("listed under a computer the account doesn't name yet", [try chat("unknown-key")], nil),
      ("no project on the new copy", [try chat("new-key", project: nil)], nil),
    ]
    for c in movedCases {
      let moved = cloudMovedSavedChat(chatId: "c", savedAccountKey: "old-key", chats: c.chats, deviceIdByMachineKey: devices)
      XCTAssertEqual(moved?.deviceId, c.expected, c.name)
      if c.expected != nil { XCTAssertEqual(moved?.projectId, "p-new", c.name) }
    }

    func lane(_ id: String, _ type: String = "worktree") -> LaneSummary {
      RemoteRosterLane(id: id, name: id, color: nil, icon: nil, laneType: type, branchRef: "ade/\(id)").asLaneSummary()
    }
    let listed = [lane(workRemoteLaneId(machineKey: "machine:other", laneId: "a"))]
    let focusedLanes = [lane("main", "primary"), lane("say-one-word"), lane("a")]
    let pickerCases: [(name: String, focusedCloudKey: String?, expected: [String])] = [
      ("focused machine is not a cloud computer: the fleet's lanes only", nil, listed.map(\.id)),
      (
        "focused cloud computer: its lanes join, no main checkout, no lane twice",
        "machine:focused",
        listed.map(\.id) + [workRemoteLaneId(machineKey: "machine:focused", laneId: "say-one-word")]
      ),
    ]
    for c in pickerCases {
      XCTAssertEqual(
        workNewChatCloudLanes(listed: listed, focusedCloudKey: c.focusedCloudKey, focusedLanes: focusedLanes).map(\.id),
        c.expected,
        c.name
      )
    }
  }
}

extension CloudAccountRequestTests {
  /// A cancel deletes a used launch computer only with the person's confirm
  /// (`?deleteComputer=1`); without it the server keeps the computer and the
  /// answer names it (`keptComputerId`).
  func testACancelDeletesAUsedComputerOnlyWithTheConfirm() async throws {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [CloudAccountStubProtocol.self]
    var client = CloudServerClient(baseURL: URL(string: "https://account.test")!, token: "token")
    client.session = URLSession(configuration: configuration)
    defer { CloudAccountStubProtocol.reset() }

    let kept = "Cancelled. Someone used its computer, so DAEX kept it. Your computer is still there with your work."
    let cases: [(name: String, confirm: Bool, answer: String, keptId: String?)] = [
      ("no confirm: the server keeps a used computer", false, #"{"launchId":"l-1","state":"cancelled","keptComputerId":"inst-9","error":"\#(kept)"}"#, "inst-9"),
      ("the person's yes: the computer goes", true, #"{"launchId":"l-1","state":"cancelled","keptComputerId":null,"error":null}"#, nil),
    ]
    for c in cases {
      CloudAccountStubProtocol.reset()
      CloudAccountStubProtocol.answer = Data(c.answer.utf8)
      let record = try await client.cancelLaunch("l-1", deleteComputer: c.confirm)
      let request = try XCTUnwrap(CloudAccountStubProtocol.deleteRequest, c.name)
      XCTAssertEqual(request.url?.path, "/cloud/launches/l-1", c.name)
      // The confirm is the request's `deleteComputer`: there only with the person's yes (other items may ride along).
      let items = URLComponents(url: try XCTUnwrap(request.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
      XCTAssertEqual(items.filter { $0.name == "deleteComputer" }.map(\.value), c.confirm ? ["1"] : [], c.name)
      XCTAssertEqual(record.keptComputerId, c.keptId, c.name)
    }
  }
}

extension CloudAccountRequestTests {
  /// Pricing v3: when a reply asks for its ad, which reply shows the ads
  /// notice, and when the words may say ads are on. Where the server
  /// delivers the notice (`noticeDue` present), only the reply asked while it
  /// was due shows it, and ads follow; ask-first places and older servers are
  /// as before.
  func testTheAdsNoticeShowsOnTheReplyThatDeliveredIt() throws {
    func ads(_ fields: String) throws -> CloudPricingState.Ads {
      try JSONDecoder().decode(CloudPricingState.Ads.self, from: Data(#"{"available":true,"discountPct":20,"windowMinutes":60,\#(fields)}"#.utf8))
    }
    // (name, ads, asks, says on, the delivering reply's notice, another reply's notice)
    let cases: [(name: String, fields: String, asks: Bool, saysOn: Bool, delivering: Bool?, other: Bool?)] = [
      ("starts on, notice due, price with ads", #""on":true,"startsOn":true,"noticeSeen":false,"noticeDue":true"#, true, true, true, nil),
      ("starts on, notice due, past the first day", #""on":false,"startsOn":true,"noticeSeen":false,"noticeDue":true"#, true, false, true, nil),
      ("starts on, delivered, no answer: its reply keeps the card, the next shows ads", #""on":true,"startsOn":true,"noticeSeen":false,"noticeDue":false"#, true, true, true, nil),
      ("an answer of yes", #""on":true,"startsOn":true,"noticeSeen":true,"noticeDue":false"#, true, true, nil, nil),
      ("turned off", #""on":false,"startsOn":true,"noticeSeen":true,"noticeDue":false"#, false, false, nil, nil),
      ("ask-first place, not answered", #""on":false,"startsOn":false,"noticeSeen":false,"noticeDue":false"#, false, false, false, false),
      ("older server, starts on, not answered", #""on":false,"startsOn":true,"noticeSeen":false"#, false, true, true, true),
    ]
    for c in cases {
      let a = try ads(c.fields)
      XCTAssertEqual(a.replyAsks, c.asks, "asks: \(c.name)")
      XCTAssertEqual(a.saysOn, c.saysOn, "says on: \(c.name)")
      XCTAssertEqual(a.replyNotice(turnKey: "c:t1", deliveryTurn: "c:t1", answeredHere: false), c.delivering, "delivering reply: \(c.name)")
      XCTAssertEqual(a.replyNotice(turnKey: "c:t2", deliveryTurn: "c:t1", answeredHere: false), c.other, "another reply: \(c.name)")
      XCTAssertNil(a.replyNotice(turnKey: "c:t1", deliveryTurn: "c:t1", answeredHere: true), "answered here: \(c.name)")
    }
  }
}

private final class LockedCounter: @unchecked Sendable {
  private let lock = NSLock()
  private var count = 0
  var value: Int { lock.withLock { count } }
  func increment() { lock.withLock { count += 1 } }
}

private final class ConditionalETagStubProtocol: URLProtocol {
  private static let lock = NSLock()
  private static var handlerStorage: ((URLRequest) -> (Int, [String: String], Data))?
  private static var recordedStorage: [URLRequest] = []

  static var recorded: [URLRequest] {
    lock.withLock { recordedStorage }
  }

  static func install(_ handler: @escaping (URLRequest) -> (Int, [String: String], Data)) {
    lock.withLock {
      recordedStorage = []
      handlerStorage = handler
    }
  }

  static func reset() {
    lock.withLock {
      recordedStorage = []
      handlerStorage = nil
    }
  }

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

  override func startLoading() {
    let handler: ((URLRequest) -> (Int, [String: String], Data))? = Self.lock.withLock {
      Self.recordedStorage.append(request)
      return Self.handlerStorage
    }
    guard let handler, let url = request.url else {
      client?.urlProtocol(self, didFailWithError: URLError(.badURL))
      return
    }
    let (status, headers, data) = handler(request)
    let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    if !data.isEmpty {
      client?.urlProtocol(self, didLoad: data)
    }
    client?.urlProtocolDidFinishLoading(self)
  }

  override func stopLoading() {}
}

extension CloudAccountRequestTests {
  private static func jwtWithSub(_ sub: String?) -> String {
    func b64url(_ dict: [String: Any]) -> String {
      let data = try! JSONSerialization.data(withJSONObject: dict)
      return data.base64EncodedString()
        .replacingOccurrences(of: "+", with: "-")
        .replacingOccurrences(of: "/", with: "_")
        .replacingOccurrences(of: "=", with: "")
    }
    let header = b64url(["alg": "RS256", "typ": "JWT"])
    let payload = b64url(sub.map { ["sub": $0] } ?? ["aud": "test"])
    return "\(header).\(payload).sig"
  }

  func testConditionalETagCacheScopesByJwtSubAndSurvivesEviction() {
    let cache = AccountConditionalETagCache(maxEntries: 2)
    XCTAssertEqual(AccountConditionalETagCache.jwtSubjectScope(from: Self.jwtWithSub("user_a")), "user_a")
    XCTAssertNil(AccountConditionalETagCache.jwtSubjectScope(from: Self.jwtWithSub(nil)))
    XCTAssertNil(AccountConditionalETagCache.jwtSubjectScope(from: "not-a-jwt"))

    cache.store(subject: "user_a", url: "https://a/1", etag: "\"e1\"", data: Data("one".utf8))
    cache.store(subject: "user_b", url: "https://a/1", etag: "\"e2\"", data: Data("two".utf8))
    XCTAssertEqual(cache.lookup(subject: "user_a", url: "https://a/1")?.etag, "\"e1\"")
    XCTAssertEqual(cache.lookup(subject: "user_b", url: "https://a/1")?.etag, "\"e2\"")

    // Pre-await capture survives LRU eviction while in flight, and touch restores it.
    let captured = cache.lookup(subject: "user_a", url: "https://a/1")
    cache.store(subject: "user_c", url: "https://a/3", etag: "\"e3\"", data: Data("three".utf8))
    XCTAssertNil(cache.lookup(subject: "user_a", url: "https://a/1"))
    if let captured {
      cache.touch(subject: "user_a", url: "https://a/1", entry: captured)
    }
    XCTAssertEqual(cache.lookup(subject: "user_a", url: "https://a/1")?.etag, "\"e1\"")

    cache.removeAll()
    XCTAssertNil(cache.lookup(subject: "user_a", url: "https://a/1"))
  }

  func testCloudBootstrapConditional304And404Fallback() async throws {
    AccountConditionalETagCache.shared.removeAll()
    defer {
      ConditionalETagStubProtocol.reset()
      AccountConditionalETagCache.shared.removeAll()
    }
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [ConditionalETagStubProtocol.self]
    let session = URLSession(configuration: config)
    let tokenA = Self.jwtWithSub("user_boot_a")
    let tokenB = Self.jwtWithSub("user_boot_b")
    let clientA = CloudServerClient(baseURL: URL(string: "https://boot.test")!, token: tokenA, session: session)
    let clientB = CloudServerClient(baseURL: URL(string: "https://boot.test")!, token: tokenB, session: session)

    let bootstrapJson = Data(#"{"machines":{"machines":[{"machineKey":"m-1","online":true,"reachableEndpoints":[]}]},"account":{"plan":"max","hours":{"state":"ok","usedMilli":0,"includedMilli":1000,"leftMilli":1000},"dueForDeletion":[]},"instances":{"data":[{"id":"inst-1","name":"box","status":"running","pastDue":false,"metadata":{}}]}}"#.utf8)
    ConditionalETagStubProtocol.install { request in
      if request.value(forHTTPHeaderField: "If-None-Match") == "\"boot-a\"" {
        return (304, [:], Data())
      }
      if request.url?.query == "instances=0" {
        return (404, [:], Data(#"{"error":{"code":"not_found"}}"#.utf8))
      }
      let tag = (request.value(forHTTPHeaderField: "Authorization")?.contains(tokenB) == true) ? "\"boot-b\"" : "\"boot-a\""
      return (200, ["ETag": tag], bootstrapJson)
    }

    let first = try await clientA.bootstrap(includeInstances: true)
    XCTAssertEqual(first?.machines.machines.map(\.machineKey), ["m-1"])
    XCTAssertEqual(first?.instances?.map(\.id), ["inst-1"])

    let second = try await clientA.bootstrap(includeInstances: true)
    XCTAssertEqual(second?.machines.machines.map(\.machineKey), ["m-1"])

    // Different account must not send user_boot_a's ETag.
    _ = try await clientB.bootstrap(includeInstances: true)

    // 404 returns nil for older Worker fallback.
    let olderWorker = try await clientA.bootstrap(includeInstances: false)
    XCTAssertNil(olderWorker)

    let sentTags = ConditionalETagStubProtocol.recorded.map { $0.value(forHTTPHeaderField: "If-None-Match") }
    XCTAssertEqual(sentTags, [nil, "\"boot-a\"", nil, nil])
  }

  func testAccountDirectoryAndAttentionRelayConditional304() async throws {
    AccountConditionalETagCache.shared.removeAll()
    defer {
      ConditionalETagStubProtocol.reset()
      AccountConditionalETagCache.shared.removeAll()
    }
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [ConditionalETagStubProtocol.self]
    let session = URLSession(configuration: config)
    let token = Self.jwtWithSub("user_cond_1")

    let machinesJson = Data(#"{"machines":[{"machineKey":"mac-1","online":true,"reachableEndpoints":[]}]}"#.utf8)
    let snapshotJson = Data(#"{"contractVersion":1,"streamId":"s-1","revision":5,"generatedAt":"2026-12-04T00:00:00.000Z","items":[],"tombstones":[]}"#.utf8)
    ConditionalETagStubProtocol.install { request in
      let path = request.url?.path ?? ""
      if path == "/account/machines" {
        if request.value(forHTTPHeaderField: "If-None-Match") == "\"m-etag-1\"" {
          return (304, [:], Data())
        }
        return (200, ["ETag": "\"m-etag-1\""], machinesJson)
      }
      if path == "/attention/account/snapshot" {
        if request.value(forHTTPHeaderField: "If-None-Match") == "\"att-0-5-abc\"" {
          return (304, [:], Data())
        }
        return (200, ["ETag": "\"att-0-5-abc\""], snapshotJson)
      }
      return (404, [:], Data())
    }

    let dirClient = AccountDirectoryClient(session: session)
    let firstMachines = try await dirClient.fetchMachineList(baseURL: URL(string: "https://dir.test")!, token: token)
    let secondMachines = try await dirClient.fetchMachineList(baseURL: URL(string: "https://dir.test")!, token: token)
    XCTAssertEqual(firstMachines.machines.map(\.machineKey), ["mac-1"])
    XCTAssertEqual(secondMachines.machines.map(\.machineKey), ["mac-1"])

    let relayClient = AccountAttentionRelayClient(session: session)
    let firstSnap = try await relayClient.fetchSnapshot(baseURL: URL(string: "https://relay.test")!, token: token, since: 0)
    let secondSnap = try await relayClient.fetchSnapshot(baseURL: URL(string: "https://relay.test")!, token: token, since: 0)
    XCTAssertEqual(firstSnap.revision, 5)
    XCTAssertEqual(secondSnap.revision, 5)

    let tags = ConditionalETagStubProtocol.recorded.map { $0.value(forHTTPHeaderField: "If-None-Match") }
    XCTAssertEqual(tags, [nil, "\"m-etag-1\"", nil, "\"att-0-5-abc\""])

    // Anti-resurrection: clearing the cache while a conditional request is in
    // flight must prevent `recordSuccess` from re-inserting the old account's ETag.
    var inFlightReq = URLRequest(url: URL(string: "https://dir.test/account/machines")!)
    inFlightReq.httpMethod = "GET"
    let lookup = AccountConditionalETagCache.shared.prepare(
      request: &inFlightReq,
      bearerToken: token,
      enabled: true
    )
    AccountConditionalETagCache.shared.removeAll()
    let okResp = HTTPURLResponse(
      url: inFlightReq.url!,
      statusCode: 200,
      httpVersion: nil,
      headerFields: ["ETag": "\"stale-after-signout\""]
    )!
    AccountConditionalETagCache.shared.recordSuccess(http: okResp, data: machinesJson, lookup: lookup)
    XCTAssertNil(
      AccountConditionalETagCache.shared.lookup(
        subject: "user_cond_1",
        url: "https://dir.test/account/machines"
      )
    )
  }

  func testOpenBundleUnsupportedErrorMatcherNeverMatchesNotFoundOrNotAllowed() {
    func err(_ message: String) -> NSError {
      NSError(domain: "ADE", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }
    XCTAssertTrue(syncIsOpenBundleUnsupportedError(err("Action 'chat.openBundle' is not exposed")))
    XCTAssertTrue(syncIsOpenBundleUnsupportedError(err("Action 'chat.openBundle' is not callable")))
    XCTAssertTrue(syncIsOpenBundleUnsupportedError(err("Action 'chat.openBundle' is unavailable on this host")))
    XCTAssertTrue(syncIsOpenBundleUnsupportedError(err("Unknown action: chat.openBundle")))
    XCTAssertTrue(syncIsOpenBundleUnsupportedError(err("Unsupported action")))
    XCTAssertFalse(syncIsOpenBundleUnsupportedError(err("Chat session 'abc' was not found")))
    XCTAssertFalse(syncIsOpenBundleUnsupportedError(err("Action is not allowed for viewer")))
  }
}
