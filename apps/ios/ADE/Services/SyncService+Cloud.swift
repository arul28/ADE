import Foundation
import OSLog

let cloudServerLog = Logger(subsystem: "com.ade.ios", category: "cloud")

// The phone's ADE Cloud page talks to whichever ADE machine it is connected to,
// through `cloud.read` and `cloud.write`: the same actions as
// `ade cloud` (apps/desktop/src/main/services/adeCloud/cloudAgentActions.ts).
// ADE Cloud access, the hours and the limits are the account's, so every machine answers
// the same. The phone is the person's own client, so nothing raises a card.

/// What a computer's own read (`GET /cloud/instances/:id`) said of it.
enum CloudInstanceOwnRead: Equatable {
  /// Its answer; `deleted` is gone.
  case found(CloudServerInstance)
  /// 404.
  case gone
  /// No answer: nothing is known.
  case unknown
}

/// The computers a new list leaves the phone with. The server's list can
/// answer without a computer for a few seconds, so one list never forgets
/// one: each earlier computer it leaves out stays until its own read answers
/// 404 or deleted (a failed read keeps it). One the list names as deleted
/// goes. The desktop, brain and web hold them the same way.
func cloudInstancesAfterList(
  previous: [CloudServerInstance],
  listed: [CloudServerInstance],
  ownRead: (String) async -> CloudInstanceOwnRead
) async -> [CloudServerInstance] {
  var kept = listed.filter { !$0.isGone }
  let named = Set(listed.map(\.id))
  for old in previous where !named.contains(old.id) {
    switch await ownRead(old.id) {
    case .found(let fresh): if !fresh.isGone { kept.append(fresh) }
    case .gone: continue
    case .unknown: kept.append(old)
    }
  }
  return kept
}

struct CloudPhoneSleep: Decodable, Equatable {
  let state: String
  let afterMinutes: Int?

  var label: String {
    switch state {
    case "auto": return "after \(afterMinutes ?? 10) min idle"
    case "never": return "never"
    default: return "once \(Brand.name) on it updates"
    }
  }
}

struct CloudPhoneAccess: Decodable {
  let enabled: Bool
}

struct CloudPhoneMachine: Decodable, Identifiable, Equatable, Hashable {
  /// A computer's CPU, memory and disk (`resources`), from the full list.
  struct Resources: Decodable, Equatable {
    let cpu: Int
    let memoryGb: Double
    let diskGb: Double
  }

  /// The lane a computer was made for (`lane`), from the full list.
  struct Lane: Decodable, Equatable {
    let laneId: String
    let laneName: String
    let projectOrigin: String?
  }

  /// What uses its disk, as it last measured itself while awake (`diskUsage`).
  /// Codable: a direct read hands the account server's copy to the page.
  struct DiskUsage: Codable, Equatable {
    struct Part: Codable, Equatable {
      let kind: String
      let label: String
      let gb: Double
      let clearable: Bool?
    }
    let totalGb: Double
    let measuredAt: Double
    let items: [Part]
  }

  /// Its lane's work as it last read it while awake (`laneWork`).
  struct LaneWork: Decodable, Equatable {
    let unpushed: Bool?
    let prState: String?
    /// When the computer read it (ms since 1970); an older server leaves it out.
    let checkedAt: Double?

    private enum CodingKeys: String, CodingKey { case unpushed, prState, checkedAt }

    init(unpushed: Bool?, prState: String?, checkedAt: Double? = nil) {
      self.unpushed = unpushed
      self.prState = prState
      self.checkedAt = checkedAt
    }

    init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      unpushed = c.lenient(Bool.self, forKey: .unpushed)
      prState = c.lenient(String.self, forKey: .prState)
      checkedAt = c.lenient(Double.self, forKey: .checkedAt).flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
    }
  }

  let instanceId: String
  let name: String?
  let machineKey: String?
  let state: String
  let type: String?
  /// "Small · 2 CPU · 4 GB": the summary list's own words (an older brain).
  let size: String?
  /// The VM-era shape id (`shape` in the summary, `shapeId` in the full list).
  let shape: String?
  /// How fast this size uses hours, compared with a Small computer.
  let hoursRate: Double?
  let sleep: CloudPhoneSleep?
  let pastDue: Bool?
  let resources: Resources?
  let lane: Lane?
  let lastActiveAtMs: Double?
  let createdAtMs: Double?
  let diskUsage: DiskUsage?
  let laneWork: LaneWork?
  let diskFull: String?
  /// `mac` on a DAEX Cloud Mac (`CloudInstance.os`); nil on Linux and from an older server.
  let os: String?
  /// A Mac's own state (queue, start, drive); nil on Linux.
  let mac: CloudMacState?
  /// What the server refuses on this computer (`CloudInstance.unsupported`); empty allows everything.
  let unsupported: [String]
  /// The server can't wake or send to it now (`statusReason` `computer_unavailable`): its sentence.
  let unavailable: String?
  /// What it used this billing period (`usedMilli`), in thousandths of a credit. Nil from an older server.
  let usedMilli: Int?

  private enum CodingKeys: String, CodingKey {
    case instanceId, name, machineKey, state, type, size, shape, shapeId, hoursRate, sleep, pastDue
    case resources, lane, lastActiveAtMs, createdAtMs, diskUsage, laneWork, diskFull
    case os, mac, unsupported, unavailable, usedMilli
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    instanceId = try c.decode(String.self, forKey: .instanceId)
    name = try c.decodeIfPresent(String.self, forKey: .name)
    machineKey = try c.decodeIfPresent(String.self, forKey: .machineKey)
    state = try c.decode(String.self, forKey: .state)
    type = try c.decodeIfPresent(String.self, forKey: .type)
    size = c.lenient(String.self, forKey: .size)
    shape = c.lenient(String.self, forKey: .shape) ?? c.lenient(String.self, forKey: .shapeId)
    hoursRate = c.lenient(Double.self, forKey: .hoursRate)
    sleep = c.lenient(CloudPhoneSleep.self, forKey: .sleep)
    pastDue = c.lenient(Bool.self, forKey: .pastDue)
    // The full list's parts are each optional: one a newer brain shapes
    // differently drops alone instead of failing the whole page.
    resources = c.lenient(Resources.self, forKey: .resources)
    lane = c.lenient(Lane.self, forKey: .lane)
    lastActiveAtMs = c.lenient(Double.self, forKey: .lastActiveAtMs)
    createdAtMs = c.lenient(Double.self, forKey: .createdAtMs)
    diskUsage = c.lenient(DiskUsage.self, forKey: .diskUsage)
    laneWork = c.lenient(LaneWork.self, forKey: .laneWork)
    diskFull = c.lenient(String.self, forKey: .diskFull)
    os = c.lenient(String.self, forKey: .os)
    mac = os == "mac" ? c.lenient(CloudMacState.self, forKey: .mac) : nil
    unsupported = c.lenient([String].self, forKey: .unsupported) ?? []
    unavailable = c.lenient(String.self, forKey: .unavailable).flatMap { nonEmptyTrimmed($0) }
    usedMilli = c.lenient(Int.self, forKey: .usedMilli)
  }

  var id: String { instanceId }
  /// A DAEX Cloud Mac: its words say start and stop, never wake and sleep.
  var isMac: Bool { os == "mac" }
  /// Where the Mac is, from the server's `mac` state; nil on Linux.
  var macPhase: CloudMacPhase? { isMac ? CloudMacPhase(mac, state: state) : nil }
  /// Whether the server lets this computer take `action` (the client never decides it).
  func allows(_ action: String) -> Bool { !unsupported.contains(action) }
  var displayName: String {
    if let laneName = lane?.laneName, !laneName.isEmpty { return laneName }
    // The name DAEX gives a computer with no lane, under either product name, is no name.
    if let name, !name.isEmpty, name != "\(Brand.cloudName) computer", name != "\(Brand.formerName) Cloud computer" { return name }
    return "Computer \(instanceId.prefix(6))"
  }
  var isVM: Bool { type == "vm" }
  var isAwake: Bool { state == "running" }
  var isAsleep: Bool { state == "asleep" || state == "stopped" }
  var isMoving: Bool { state == "starting" || state == "stopping" || state == "deleting" }
  /// A computer the account pays for that holds no lane (made before lanes
  /// had their own computer). Only the full list says; the summary has no lanes.
  var noLane: Bool { lane == nil && resources != nil }

  var stateLabel: String {
    if unavailable != nil, !isAwake { return CloudMacWords.unavailableLabel }
    if let macPhase { return macPhase.label }
    switch state {
    case "running": return "Awake"
    case "asleep", "stopped": return "Asleep"
    case "starting", "stopping", "deleting": return "Changing"
    default: return "Needs a look"
    }
  }

  static func == (lhs: Self, rhs: Self) -> Bool {
    lhs.instanceId == rhs.instanceId && lhs.state == rhs.state && lhs.name == rhs.name
      && lhs.shape == rhs.shape && lhs.hoursRate == rhs.hoursRate && lhs.sleep == rhs.sleep
      && lhs.resources == rhs.resources && lhs.lane == rhs.lane && lhs.lastActiveAtMs == rhs.lastActiveAtMs
      && lhs.diskUsage == rhs.diskUsage && lhs.laneWork == rhs.laneWork
      && lhs.os == rhs.os && lhs.mac == rhs.mac && lhs.unsupported == rhs.unsupported && lhs.unavailable == rhs.unavailable
      && lhs.usedMilli == rhs.usedMilli
  }

  func hash(into hasher: inout Hasher) { hasher.combine(instanceId) }
}

/// The DAEX Cloud Mac offer (`catalog.mac`, `CloudMacOffer`): sent only while
/// the server's switch reaches the account. With no offer, nothing about a
/// Mac shows. Every number here is the catalog's, never the phone's.
struct CloudMacOffer: Decodable, Equatable {
  /// A provider that doesn't run on a Mac in a chat, a CLI session or both, with the server's sentence.
  struct Provider: Decodable, Equatable {
    let provider: String
    let chat: Bool
    let cli: Bool
    let sentence: String?
  }
  let label: String?
  let cpu: Int
  let memoryGb: Double
  let driveGb: Double
  /// What a running Mac uses each minute, in thousandths of a credit (full price).
  let creditMilliPerMinute: Double
  /// Pricing v3 only: what it uses each minute at the price with ads. Nil: one price.
  let adCreditMilliPerMinute: Double?
  /// A Mac stops this many minutes after its work stops; an older server leaves it out.
  let stopAfterIdleMinutes: Int?
  let summary: String?
  let keeps: String?
  let providers: [Provider]

  private enum CodingKeys: String, CodingKey { case label, cpu, memoryGb, driveGb, creditMilliPerMinute, adCreditMilliPerMinute, stopAfterIdleMinutes, summary, keeps, providers }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    label = c.lenient(String.self, forKey: .label).flatMap { nonEmptyTrimmed($0) }
    cpu = try c.decode(Int.self, forKey: .cpu)
    memoryGb = try c.decode(Double.self, forKey: .memoryGb)
    driveGb = try c.decode(Double.self, forKey: .driveGb)
    creditMilliPerMinute = try c.decode(Double.self, forKey: .creditMilliPerMinute)
    adCreditMilliPerMinute = c.lenient(Double.self, forKey: .adCreditMilliPerMinute)
    stopAfterIdleMinutes = c.lenient(Double.self, forKey: .stopAfterIdleMinutes).flatMap { $0.isFinite && $0 >= 1 ? Int($0.rounded()) : nil }
    summary = c.lenient(String.self, forKey: .summary).flatMap { nonEmptyTrimmed($0) }
    keeps = c.lenient(String.self, forKey: .keeps).flatMap { nonEmptyTrimmed($0) }
    providers = c.lenient([Provider].self, forKey: .providers) ?? []
  }
}

/// A Mac's state beside its status (`CloudMacState`): `queued`, `starting`,
/// `running`, `stopping`, `stopped`, with why a start failed and its drive.
struct CloudMacState: Codable, Equatable {
  struct Drive: Codable, Equatable {
    /// While it runs: the drive as this run's brain last reported it (bytes). The server sends it only from this run.
    struct Live: Codable, Equatable {
      let usedBytes: Double
      let totalBytes: Double
    }
    let sizeGb: Double
    let usedGb: Double?
    let savedAt: Double?
    var live: Live? = nil
  }
  let state: String
  let since: Double?
  let message: String?
  let startFailed: Bool?
  /// `queue_expired`, `unavailable` or `drive_lost`, set exactly when `startFailed` is.
  let failure: String?
  let drive: Drive?

  private enum CodingKeys: String, CodingKey { case state, since, message, startFailed, failure, drive }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    state = try c.decode(String.self, forKey: .state)
    since = c.lenient(Double.self, forKey: .since)
    message = c.lenient(String.self, forKey: .message).flatMap { nonEmptyTrimmed($0) }
    startFailed = c.lenient(Bool.self, forKey: .startFailed)
    failure = c.lenient(String.self, forKey: .failure)
    drive = c.lenient(Drive.self, forKey: .drive)
  }
}

/// The account's plan, hours, disk, computers and catalog (`account` in
/// `cloud.read list`; the server's `CloudAccountState`). Every part past the
/// plan and hours is optional: an older server leaves it out, and the page
/// leaves out what it can't say.
struct CloudPhoneAccount: Decodable, Equatable {
  struct Hours: Decodable, Equatable {
    let includedMilli: Int
    let leftMilli: Int
    /// Used this period; nil from a payload that leaves it out.
    let usedMilli: Int?
    let state: String
  }

  struct ExtraHours: Decodable, Equatable {
    let available: Bool
    let enabled: Bool
    let usedMilli: Int?
  }

  struct Disk: Decodable, Equatable {
    let usedGb: Double
    let limitGb: Double?
  }

  /// How many cloud computers the account has (asleep or not) and how many
  /// are awake. `limit` is the plan's computer limit (read it through
  /// `CloudPhoneAccount.computerLimit`); `nextPlan` is the next plan up and
  /// its limit (`CloudNextPlan`), nil on Max. The same object a
  /// `computer_limit` refusal carries.
  struct Computers: Decodable, Equatable {
    let total: Int
    let awake: Int
    let limit: Int?
    let nextPlan: CloudComputerLimit.NextPlan?

    private enum CodingKeys: String, CodingKey { case total, awake, limit, nextPlan }

    init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      total = try c.decode(Int.self, forKey: .total)
      awake = try c.decode(Int.self, forKey: .awake)
      limit = c.lenient(Int.self, forKey: .limit)
      nextPlan = c.lenient(CloudComputerLimit.NextPlan.self, forKey: .nextPlan)
    }
  }

  /// The ADE Cloud iPhone's access for this account (`CloudAccountPhone`):
  /// `on`, else nothing of it shows. Older servers sent `soon`.
  struct Phone: Decodable, Equatable {
    let access: String
    /// The credits the iPhone used this period, in thousandths. The
    /// computers' share is the rest of `hours.usedMilli`. Nil from an older
    /// server.
    let creditsUsedMilli: Int?
    /// A tester's pick of who runs their phones (`auto`, `nomac`, `revyl`):
    /// sent only to accounts on the iPhone's beta list, which may change it
    /// (`POST /cloud/phone/provider`). Nil for everyone else.
    let providerChoice: String?

    private enum CodingKeys: String, CodingKey { case access, creditsUsedMilli, providerChoice }

    init(access: String, creditsUsedMilli: Int? = nil, providerChoice: String? = nil) {
      self.access = access
      self.creditsUsedMilli = creditsUsedMilli
      self.providerChoice = providerChoice
    }

    init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      access = try c.decode(String.self, forKey: .access)
      creditsUsedMilli = c.lenient(Int.self, forKey: .creditsUsedMilli)
      providerChoice = c.lenient(String.self, forKey: .providerChoice).flatMap { nonEmptyTrimmed($0) }
    }
  }

  /// Credits (`CloudAccountState.credits`): `hours` is one balance of
  /// credits, in thousandths (a Medium computer uses one an hour), and the
  /// ADE Cloud iPhone draws from it at `phoneMilliPerMinute` a minute.
  struct Credits: Decodable, Equatable {
    let phoneMilliPerMinute: Int
  }

  struct RecentUse: Decodable, Equatable {
    let days: Double
    let usedMilli: Double
  }

  struct Billing: Decodable, Equatable {
    /// When this period began (ms); the plan confirmation keys on it.
    let periodStart: Double?
    let periodEnd: Double
    let cancelAtPeriodEnd: Bool?
    let nextPlanId: String?
    let notice: String?
  }

  struct EarnedHours: Decodable, Equatable {
    let leftMilli: Int
  }

  struct FreePlan: Decodable, Equatable {
    let state: String
    let sentence: String?
    /// The free plan's GitHub rules (`CloudFreePlanGithub`); older servers leave it out.
    let github: FreePlanGithub?

    init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      state = try c.decode(String.self, forKey: .state)
      sentence = c.lenient(String.self, forKey: .sentence)
      github = c.lenient(FreePlanGithub.self, forKey: .github)
    }

    private enum CodingKeys: String, CodingKey { case state, sentence, github }
  }

  /// Why the free plan has no hours under its GitHub rules: `no_github`,
  /// `too_new` (free hours start at `oldEnoughAt`, ms), `used` (that GitHub
  /// account gives another ADE account its free plan), `checking`; `ok` when
  /// nothing is held. Every field optional, so a newer server never breaks it.
  struct FreePlanGithub: Decodable, Equatable {
    let state: String?
    let oldEnoughAt: Double?
    let githubLogin: String?
    /// A card saved with no charge starts the free credits now (`too_new` only).
    let canUnlockWithCard: Bool?
  }

  /// What goes over a cheaper plan's limits (`CloudPlanCleanup`). ADE frees
  /// nothing on its own: the person picks on the desktop. `startsAt`: when a
  /// waiting cheaper plan starts (nil once it is in force, when no new
  /// computer can be made). `freeing`: ADE is freeing the person's pick now.
  struct PlanCleanup: Decodable, Equatable {
    struct Freeing: Decodable, Equatable {
      let instanceIds: [String]?
    }
    let planId: String?
    let sentence: String?
    let startsAt: Double?
    let freeing: Freeing?
  }

  /// What a cheaper plan's limits freed and kept (`CloudPlanCleanupDone`, no
  /// sentence: the phone builds it as `planCleanupDoneSentence` does).
  struct PlanCleanupDone: Decodable, Equatable {
    struct Freed: Decodable, Equatable {
      let name: String
      let branch: String?
      /// The computer held a lane, which ADE kept; nil (an older server) reads as no.
      let laneKept: Bool?
      /// False when the person chose to delete it without pushing; nil (an older server) reads as pushed.
      let pushed: Bool?
    }
    struct Kept: Decodable, Equatable {
      let name: String
    }
    let at: Double
    let planId: String
    let freed: [Freed]
    let kept: [Kept]
  }

  /// Timed wake-ups this period cancelled (`CloudTimedWakesCancelled`, no
  /// sentence: the phone builds it as `timedWakesCancelledSentence` does).
  struct TimedWakesCancelled: Decodable, Equatable {
    let at: Double
    let count: Int
    /// `out_of_hours`, or `over_plan_disk` from a server before Pricing v2.
    let reason: String
  }

  /// A computer the idle cleanup warned about, or kept because its work
  /// couldn't be saved (`CloudIdleCleanupEntry`). The phone shows the warning
  /// and how to keep it; "Keep it" is on the computer's page.
  struct IdleCleanup: Decodable, Equatable {
    struct IgnoredFiles: Decodable, Equatable {
      let paths: [String]
      let more: Int
      let rebuildable: Int?
      /// Some lane couldn't be read, so there may be more than listed.
      let incomplete: Bool?
    }
    struct Held: Decodable, Equatable {
      let at: Double
      let reason: String
      /// When ADE tries again; an older server leaves it out (`deletesAt` then).
      let retryAt: Double?
      /// What ends the hold (`CloudIdleHeldKind`): the server decides it. An
      /// older server leaves it out; missing or unknown reads as `open_once`.
      let kind: String?
    }
    let instanceId: String
    let name: String?
    let deletesAt: Double
    let laneName: String?
    let branch: String?
    let idleDays: Int?
    let ignoredFiles: IgnoredFiles?
    let held: Held?

    private enum CodingKeys: String, CodingKey {
      case instanceId, name, deletesAt, laneName, branch, idleDays, ignoredFiles, held
    }

    init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      instanceId = try c.decode(String.self, forKey: .instanceId)
      deletesAt = try c.decode(Double.self, forKey: .deletesAt)
      name = c.lenient(String.self, forKey: .name)
      laneName = c.lenient(String.self, forKey: .laneName)
      branch = c.lenient(String.self, forKey: .branch)
      idleDays = c.lenient(Int.self, forKey: .idleDays)
      ignoredFiles = c.lenient(IgnoredFiles.self, forKey: .ignoredFiles)
      held = c.lenient(Held.self, forKey: .held)
    }

    var displayName: String {
      if let laneName, !laneName.isEmpty { return laneName }
      if let name, !name.isEmpty { return name }
      return "Computer \(instanceId.prefix(6))"
    }
  }

  /// What one plan includes. The price is in the payload but the phone never
  /// shows it (App Store rule: the iPhone app does not sell plans). `diskGb`
  /// is for older builds only and is not read.
  struct PlanFacts: Decodable, Equatable {
    /// A month's hours for the sizes bigger than Small, in thousandths of a
    /// Medium-hour. Small computers never use them.
    let includedMilli: Int
    /// How many cloud computers the plan allows, asleep or not.
    let computerLimit: Int?
    /// Extra hours past the plan are sold on it (never shown as a price).
    let extraHourCents: Double?
  }

  struct Catalog: Decodable, Equatable {
    struct Plans: Decodable, Equatable {
      let free: PlanFacts
      let paid: PlanFacts
      let plus: PlanFacts?
      let pro: PlanFacts?
      let max: PlanFacts?
    }
    struct Size: Decodable, Equatable {
      let type: String
      let cpu: Int
      let memoryGb: Double
      let multiplierMilli: Int
      let tier: String?
      let label: String?
      let diskMaxGb: Double?
      /// Pricing v3: this size's ad price, in the unit of `multiplierMilli`
      /// (the full price). Nil while Pricing v3 doesn't reach the account.
      let adMultiplierMilli: Int?
    }
    /// Pricing v3: the iPhone's full and ad rate, in thousandths a minute.
    struct PhoneRates: Decodable, Equatable {
      let milliPerMinute: Int
      let adMilliPerMinute: Int
    }
    let plans: Plans
    let sizes: [Size]
    /// Pricing v3: shown credits = milli / 1000 x `creditScale`. Nil: the old unit.
    let creditScale: Int?
    let phone: PhoneRates?
    /// Pricing v3: Free's Small full rate an hour for this account, whatever
    /// the viewer's plan (the Free plan card's Small line); 0 while Small on
    /// Free is free. Nil from older servers.
    let freeSmallMilli: Int?
    /// The DAEX Cloud Mac offer; nil (or a rate of 0) shows no Mac anywhere.
    let mac: CloudMacOffer?

    private enum CodingKeys: String, CodingKey { case plans, sizes, creditScale, phone, freeSmallMilli, mac }

    init(from decoder: Decoder) throws {
      let c = try decoder.container(keyedBy: CodingKeys.self)
      plans = try c.decode(Plans.self, forKey: .plans)
      sizes = try c.decode([Size].self, forKey: .sizes)
      creditScale = try c.decodeIfPresent(Int.self, forKey: .creditScale)
      phone = try c.decodeIfPresent(PhoneRates.self, forKey: .phone)
      freeSmallMilli = try c.decodeIfPresent(Int.self, forKey: .freeSmallMilli)
      mac = c.lenient(CloudMacOffer.self, forKey: .mac).flatMap { $0.creditMilliPerMinute > 0 ? $0 : nil }
    }
  }

  let plan: String
  /// The plan whose rules apply now (`rules`): a past_due account pays for a
  /// plan but runs on Free's until a paid invoice. Nil from an older server.
  let rules: String?
  let planId: String?
  let hours: Hours
  let extraHours: ExtraHours?
  let disk: Disk?
  let computers: Computers?
  let recentUse: RecentUse?
  let billing: Billing?
  let catalog: Catalog?
  let earnedHours: EarnedHours?
  let freePlan: FreePlan?
  let planCleanup: PlanCleanup?
  let planCleanupDone: PlanCleanupDone?
  let timedWakesCancelled: TimedWakesCancelled?
  /// The idle cleanup's warnings; an older server sends the 30-day list's
  /// entries, which decode with only an id and a date.
  let dueForDeletion: [IdleCleanup]
  let referral: CloudPhoneReferral?
  /// `var` so a read that started before a provider pick keeps the pick (`AccountCloudStore.setPhoneProvider`).
  var phone: Phone?
  /// The iPhone's rate of the credits (`CloudBalanceWords`). Always credits:
  /// absent (an older server) reads as one credit a minute.
  let credits: Credits?
  /// Sponsored cards in this account's ADE Cloud chats (`CloudSponsoredState`).
  /// Absent while the server's switch doesn't reach the account: nothing
  /// shows. A consent answer replaces it (`AccountCloudStore.noteSponsored`).
  var sponsored: CloudSponsoredState?
  /// ADE Free Models (`CloudFreeModelsState`), on any plan and machine. Absent
  /// while the server's switch or key is off: no ADE Free Model shows. A
  /// consent answer replaces it (`AccountCloudStore.noteFreeModels`).
  var freeModels: CloudFreeModelsState?
  /// Pricing v3 (`CloudPricingState`): the ad price, what each computer and
  /// the iPhone cost now, and the ads switch. Absent while Pricing v3 doesn't
  /// reach the account (or the read came without the phone's header): every
  /// screen is today's. Only the phone's own read has it for this phone's
  /// country; a consent answer is followed by a new read.
  var pricing: CloudPricingState?

  private enum CodingKeys: String, CodingKey {
    case plan, rules, planId, hours, extraHours, disk, computers, recentUse, billing, catalog
    case earnedHours, freePlan, planCleanup, planCleanupDone, timedWakesCancelled, dueForDeletion, referral, phone, credits, sponsored, freeModels, pricing
  }

  init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    plan = try c.decode(String.self, forKey: .plan)
    rules = c.lenient(String.self, forKey: .rules)
    planId = c.lenient(String.self, forKey: .planId)
    hours = try c.decode(Hours.self, forKey: .hours)
    extraHours = c.lenient(ExtraHours.self, forKey: .extraHours)
    disk = c.lenient(Disk.self, forKey: .disk)
    computers = c.lenient(Computers.self, forKey: .computers)
    recentUse = c.lenient(RecentUse.self, forKey: .recentUse)
    billing = c.lenient(Billing.self, forKey: .billing)
    catalog = c.lenient(Catalog.self, forKey: .catalog)
    earnedHours = c.lenient(EarnedHours.self, forKey: .earnedHours)
    freePlan = c.lenient(FreePlan.self, forKey: .freePlan)
    planCleanup = c.lenient(PlanCleanup.self, forKey: .planCleanup)
    planCleanupDone = c.lenient(PlanCleanupDone.self, forKey: .planCleanupDone)
    timedWakesCancelled = c.lenient(TimedWakesCancelled.self, forKey: .timedWakesCancelled)
    dueForDeletion = c.lenient([IdleCleanup].self, forKey: .dueForDeletion) ?? []
    referral = c.lenient(CloudPhoneReferral.self, forKey: .referral)
    phone = c.lenient(Phone.self, forKey: .phone)
    // A rate of 0 or less is no rate: read as absent (one credit a minute) rather than divide by it.
    credits = c.lenient(Credits.self, forKey: .credits).flatMap { $0.phoneMilliPerMinute > 0 ? $0 : nil }
    sponsored = c.lenient(CloudSponsoredState.self, forKey: .sponsored)
    freeModels = c.lenient(CloudFreeModelsState.self, forKey: .freeModels)
    pricing = c.lenient(CloudPricingState.self, forKey: .pricing)
  }

  /// The free plan's rules apply now: its holds and its pause at run-out.
  /// `rules`, else the stored plan on an older server. Not "pays nothing":
  /// that is `plan`.
  var freeRulesApply: Bool { (rules ?? plan) == "free" }

  /// The plan's computer limit (`docs/features/ade-cloud/README.md`, "Plans, credits and sizes").
  var computerLimit: Int? {
    guard let limit = computers?.limit, limit > 0 else { return nil }
    return limit
  }

  /// Every cloud computer the plan allows is taken: a new lane is refused.
  var atComputerLimit: Bool {
    guard let limit = computerLimit, let total = computers?.total else { return false }
    return total >= limit
  }

  /// The ADE Cloud iPhone is on for this account. Anything else (`off`, an
  /// older server's `soon`, no answer) shows nothing of it.
  var phoneOn: Bool { phone?.access == "on" }

  /// Out of credits for this period, as the server counts it.
  var outOfHours: Bool { hours.state == "zero" }

  /// The account counts in credits: one balance the ADE Cloud iPhone draws from too.
  var usesCredits: Bool { credits != nil }

  /// `free`, `plus`, `pro` or `max` (`cloudPlanIdOf`): a paid account of an older server is Plus.
  var currentPlanId: String {
    if plan == "free" { return "free" }
    if let planId, planId == "pro" || planId == "max" { return planId }
    return "plus"
  }
}

/// The account's invite link and what it earned (`CloudReferralSummary`).
/// The code and link are the person's own, shown to them to share; they never
/// go to analytics.
struct CloudPhoneReferral: Decodable, Equatable {
  let code: String
  let link: String
  let friendsJoined: Int
  let rewardsPaid: Int
  let rewardsLeft: Int
  let rewardLimit: Int
  let rewardMilli: Int
  let hoursEarnedMilli: Int
  /// May still enter someone's code (no referrer yet, inside the window).
  let canEnterCode: Bool
  let enterCodeUntil: Double?
  let hasReferrer: Bool
  /// `pending`, `rewarded` or `refused` once this account entered a code.
  let referredState: String?

  /// "Were you invited?" shows only while the account may still enter a code.
  var offersCodeBox: Bool { canEnterCode && !hasReferrer }
}

/// `invite_redeem`'s answer: accepted (and whether both got their hours at
/// once), or refused with the server's reason and its sentence to show.
struct CloudPhoneInviteOutcome: Decodable {
  let ok: Bool
  let rewarded: Bool?
  let referral: CloudPhoneReferral?
  let reason: String?
  let message: String?
}

struct CloudPhoneList: Decodable {
  let machines: [CloudPhoneMachine]
  let runningCount: Int?
  let account: CloudPhoneAccount?
}

struct CloudPhoneLimits: Decodable, Equatable {
  let unattendedSpend: Bool
  let machinesPerDay: Int
  let maxShape: String
  let preset: String
  /// Older apps' limit on paid extra disk (no longer sold since Pricing v2), in cents a month. Kept as saved; never a limit.
  let extraDiskMonthCents: Int?
  /// "May they start a Mac?" (`CloudAgentLimits.allowMacStart`); nil from an older computer or server, read as no.
  var allowMacStart: Bool? = nil
  /// Saved always-allow rules (`CloudAgentLimits.alwaysAllow`); nil from an older computer or server, read as empty.
  var alwaysAllow: [CloudAgentAlwaysAllowRule]? = nil
}

/// A make, copy or move the phone started in the background (`make_status`).
struct CloudPhoneMakeJob: Decodable, Equatable {
  let requestId: String
  let kind: String
  let stage: String
  let message: String
  let instanceId: String?
  /// While the new machine waits for the person: the sign-in link to approve.
  let approvalUrl: String?
  let done: Bool
  let error: String?

  /// The approval as the phone's own sign-in sheet takes it: the custom-scheme
  /// form, which works whatever host the account service answers from.
  var approvalRequest: DeviceSignInRequest? {
    guard let raw = approvalUrl,
          let components = URLComponents(string: raw),
          let code = components.queryItems?.first(where: { $0.name == "user_code" })?.value,
          let url = URL(string: "ade://device?user_code=\(code)") else { return nil }
    return DeviceSignInRequest(url: url)
  }
}

struct CloudPhoneMakeStarted: Decodable {
  let requestId: String
}

/// Any answer: the write's own result isn't read, only that it worked.
struct CloudPhoneAck: Decodable {
  init(from decoder: Decoder) throws {}
}

@MainActor
extension SyncService {
  /// The connected machine can run the ADE Cloud page.
  var cloudSupported: Bool { supportsRemoteAction("cloud.read") }

  func cloudRead<T: Decodable>(_ action: String, args: [String: Any] = [:], as type: T.Type) async throws -> T {
    try await sendDecodableCommand(action: "cloud.read", args: ["action": action, "args": args], as: type)
  }

  /// Writes that wait on the provider (a wake, a resize restart) take longer than an ordinary command.
  func cloudWrite<T: Decodable>(_ action: String, args: [String: Any] = [:], as type: T.Type) async throws -> T {
    try await sendDecodableCommand(
      action: "cloud.write",
      args: ["action": action, "args": args],
      timeoutNanoseconds: 120 * 1_000_000_000,
      as: type
    )
  }

  /// The person's answer to an agent's size request card, and later how the
  /// change ended (`cloud.tier_request_answer`), on the CHAT's own machine:
  /// that machine marks the card answered for every surface and tells the
  /// agent. Routed by the chat (`chatCommandScope`), never the focused machine.
  func answerCloudTierRequest(chatSessionId: String, requestId: String, answer: String, outcome: String? = nil, error: String? = nil) async throws {
    var args: [String: Any] = ["chatSessionId": chatSessionId, "requestId": requestId, "answer": answer]
    if let outcome { args["outcome"] = outcome }
    if let error, !error.isEmpty { args["error"] = error }
    let scope = chatCommandScope(for: chatSessionId)
    _ = try await sendDecodableCommand(
      action: "cloud.write",
      args: ["action": "tier_request_answer", "args": args],
      timeoutNanoseconds: 30 * 1_000_000_000,
      targetProjectId: scope.projectId,
      targetProjectRootPath: scope.rootPath,
      // `cloud.write` is machine-wide, but the card is read from the chat's project there.
      keepsProjectForRuntimeAction: true,
      as: CloudPhoneAck.self
    )
  }

  /// The asking chat as a move's record keeps it (`requestedByChatPin`): a
  /// saved-chat pin that names the chat's ADE Cloud computer by its account
  /// key (`cloud-saved:<key>`), as the desktop and ADE Web read it. Whoever
  /// follows the move there tells the chat on the new computer, after the
  /// phone closes too. Nil for a chat on no ADE Cloud computer or with no project.
  func cloudTierRequestChatPin(sessionId: String) -> [String: String]? {
    guard let key = chatThreadKey(for: sessionId), isCloudFleetKey(key.machineKey),
          let accountKey = cloudAccountMachineKey(fleetKey: key.machineKey).flatMap({ nonEmptyTrimmed($0) }) else { return nil }
    let projectId: String
    let rootPath: String?
    switch key.scope {
    case .crossProject(let id, let root):
      projectId = id
      rootPath = root
    case .project(let id):
      projectId = id
      rootPath = activeProjectRootPath
    case .personal:
      return nil
    }
    guard let projectId = nonEmptyTrimmed(projectId), let rootPath = rootPath.flatMap({ nonEmptyTrimmed($0) }) else { return nil }
    return ["kind": "remote", "targetId": "cloud-saved:\(accountKey)", "projectId": projectId, "rootPath": rootPath]
  }

  /// Whether the account pays for ADE Cloud, or nil while that can't be read
  /// (ADE Cloud is off for the account, an older machine, no connection).
  /// One account read, no computers: the CTO's home chooser needs only the
  /// plan to word its one ADE Cloud row.
  func readCloudPlanIsPaid() async -> Bool? {
    guard cloudAvailable, cloudSupported, connectionState == .connected else { return nil }
    guard let account = try? await cloudRead("hours", as: CloudPhoneAccount.self) else { return nil }
    return account.currentPlanId != "free"
  }

  /// The account's invite summary (`cloud.read referral`); nil without ADE
  /// Cloud, on an older machine, or when it can't be read.
  func readCloudReferral() async -> CloudPhoneReferral? {
    guard cloudAvailable, cloudSupported else { return nil }
    return try? await cloudRead("referral", as: CloudPhoneReferral.self)
  }

  /// Enters someone's invite (a pasted link, an `ade://` link or the bare
  /// code) for this account. Logs the funnel with no code in it.
  func redeemCloudInvite(_ code: String) async -> CloudPhoneInviteOutcome {
    do {
      let outcome = try await cloudWrite("invite_redeem", args: ["code": code], as: CloudPhoneInviteOutcome.self)
      ProductAnalytics.shared.captureInvite(.codeEntered, outcome: outcome.ok ? "accepted" : "refused_\(outcome.reason ?? "unavailable")")
      return outcome
    } catch {
      ProductAnalytics.shared.captureInvite(.codeEntered, outcome: "refused_unavailable")
      return CloudPhoneInviteOutcome(ok: false, rewarded: nil, referral: nil, reason: "unavailable", message: "\(Brand.name) couldn't check that code. Try again in a moment.")
    }
  }

  /// Whether ADE Cloud exists for this account: the connected machine's answer
  /// from the server. Off the list, on an older machine, or with no answer,
  /// it's no, and every cloud entry on the phone is gone.
  /// An answer that lands after the phone left that machine is dropped: the
  /// read the new connection starts decides.
  func refreshCloudAvailability() async {
    guard cloudSupported else {
      cloudAvailable = false
      return
    }
    let host = activeHostProfile?.hostIdentity
    let access = try? await cloudRead("access", as: CloudPhoneAccess.self)
    let enabled = access?.enabled ?? false
    guard isAttached, activeHostProfile?.hostIdentity == host else { return }
    cloudAvailable = enabled
    // Which computers are ADE Cloud ones: their work always lists. A clear
    // "no access" empties the list; no answer keeps the saved one.
    if enabled {
      if let list = try? await cloudRead("list", as: CloudPhoneList.self),
         isAttached, activeHostProfile?.hostIdentity == host {
        setCloudMachines(list.machines)
      }
    } else if access != nil {
      setCloudMachines([])
    }
  }

  /// Wakes the cloud box behind an account machine before the phone dials
  /// it, through the machine the phone is on now, else through another
  /// connected machine that can send cloud commands, else through the
  /// account server itself. `name` is the computer's name for the failure
  /// message.
  func wakeCloudMachineIfNeeded(machineKey: String?, name: String) async -> CloudWakeResult {
    guard let machineKey = syncNonEmpty(machineKey) else { return .skipped }
    // Each way is tried in turn: a computer that could not send it (an
    // older one, one whose own server call failed) leaves it to the next.
    if cloudSupported, connectionState == .connected,
       let list = try? await cloudRead("list", as: CloudPhoneList.self),
       let box = list.machines.first(where: { $0.machineKey == machineKey }) {
      if box.isAwake { return .started }
      if (try? await cloudWrite("wake", args: ["machine": box.instanceId], as: CloudPhoneAck.self)) != nil {
        noteCloudWakeRequested(accountMachineKey: machineKey)
        return .started
      }
    }
    if let fleet = machineFleet,
       let connection = fleet.liveMachineKeys.lazy
         .compactMap({ fleet.connection(for: $0) })
         .first(where: { $0.supportsAction("cloud.read") && $0.supportsAction("cloud.write") }),
       let raw = try? await connection.sendCommand(
         action: "cloud.read",
         args: ["action": "list", "args": [String: Any]()],
         projectId: nil,
         projectRootPath: nil
       ),
       let list = machineConnectionDecode(raw, as: CloudPhoneList.self),
       let box = list.machines.first(where: { $0.machineKey == machineKey }) {
      if box.isAwake { return .started }
      if (try? await connection.sendCommand(
        action: "cloud.write",
        args: ["action": "wake", "args": ["machine": box.instanceId]],
        projectId: nil,
        projectRootPath: nil,
        timeoutNanoseconds: 120 * 1_000_000_000
      )) != nil {
        noteCloudWakeRequested(accountMachineKey: machineKey)
        return .started
      }
    }
    // No connected computer sent it: the phone asks the account server.
    return await wakeCloudMachineThroughServer(machineKey: machineKey, name: name)
  }

}

// MARK: - ADE Cloud straight from the account server

/// How a wake of an ADE Cloud computer went.
/// What the account says about a computer that changes when it comes up: its
/// last heartbeat and the addresses it published. A pairing that failed is
/// worth another try once either one moves.
struct CloudPairingSignal: Equatable {
  let lastSeenAt: Double?
  let endpoints: [AccountMachineEndpoint]

  init(_ machine: AccountMachine) {
    lastSeenAt = machine.lastSeenAt
    endpoints = machine.reachableEndpoints
  }
}

enum CloudWakeResult: Equatable {
  /// It is awake, coming up, or the start was sent.
  case started
  /// It cannot wake now; the message says why, in words for the person.
  case failed(String)
  /// Not a cloud computer, or the account changed meanwhile: nothing to say.
  case skipped
}

// The phone asks the account server itself, with its own account sign-in,
// for what a sleeping ADE Cloud computer cannot answer: the computers
// (`GET /cloud/instances`), their saved chats (`GET /cloud/chats`) and a wake
// (`POST /cloud/instances/:id/start`). The desktop uses the same routes. No
// connected computer is needed, so the work of a computer this phone never
// connected to still lists, and opening it wakes the computer.

// `CloudServerInstance`, `CloudSavedChatRow` and `CloudServerClient` live in
// `CloudServerClient.swift`.

@MainActor
extension SyncService {
  /// How often the phone asks the account server at most. Asked when the
  /// account's machine list loads (sign-in, the app coming back to the
  /// front), never on a timer.
  static let cloudServerReadFloor: TimeInterval = 30

  /// A client for the account server with this phone's sign-in, or nil when
  /// signed out or not configured.
  func cloudServerClient() async -> CloudServerClient? {
    guard let baseURL = AccountConfig.directoryBaseURL else { return nil }
    let account = AccountService.shared
    guard let session = await account.pairingSession() else { return nil }
    return CloudServerClient(baseURL: baseURL, token: session.token, refreshToken: {
      guard account.isPairingCommitAuthorized(session.authorization) else { return nil }
      return try? await account.freshRelaySession(expectedAuthorization: session.authorization).token
    })
  }

  /// What one machine's saved chats say about a chat a link names (reads
  /// only, no wake): the chat's saved copy, and the server's own answer about
  /// the machine's computer from the first row that names one. Up to 3 pages
  /// of 200, stopping at the chat. The cached `cloudSavedChats` may not be
  /// read yet on a cold start from a link, so this asks the server itself.
  func cloudSavedChatLookup(machineKey: String, chatId: String) async -> CloudSavedChatLookup {
    guard let client = await cloudServerClient() else { return CloudSavedChatLookup(copy: nil, computerDeleted: nil, failed: true) }
    var copy: CloudSavedChatRow?
    var computerDeleted: Bool?
    var cursor: String?
    do {
      for _ in 0..<3 {
        let page = try await client.savedChatsPage(machine: machineKey, cursor: cursor)
        for row in page.chats {
          if computerDeleted == nil, let computer = row.computer { computerDeleted = computer.isDeleted }
          if copy == nil, row.chatId == chatId { copy = row }
        }
        guard copy == nil, let next = page.nextCursor, next != cursor else { break }
        cursor = next
      }
    } catch CloudServerClient.Failure.noAccess {
      return CloudSavedChatLookup(copy: nil, computerDeleted: nil, failed: false)
    } catch {
      cloudServerLog.error("cloud_server read=chats machine failed error=\(String(describing: error), privacy: .public)")
      return CloudSavedChatLookup(copy: nil, computerDeleted: nil, failed: true)
    }
    return CloudSavedChatLookup(copy: copy, computerDeleted: computerDeleted, failed: false)
  }

  /// Forgets the last account's ADE Cloud computers and saved chats (an
  /// account change), so the next account reads its own at once.
  func clearCloudServerCache() {
    cloudServerReadTask?.cancel()
    cloudServerReadTask = nil
    cloudServerReadAt = nil
    cloudServerReadCompletedAt = nil
    bootstrappedCloudInstances = nil
    bootstrappedCloudInstancesAt = nil
    cloudJoinedKeysAsked = []
    cloudServerReadFinished = false
    cloudServerLastReadFailed = false
    cloudServerInstances = []
    cloudSavedChats = []
    cloudDeletedLaneTicks = [:]
    // The last account's chat launches from this phone go too.
    AccountCloudLaunchStore.shared.reset()
    // And its ADE Cloud account state, held messages and saved transcripts.
    AccountCloudStore.shared.reset()
    // And its saved Git summaries, CLI and shell copies, and Linear answers.
    CloudAtRestStore.shared.reset()
    AccountLinearCache.shared.reset()
    // And its scouts (the registry is the account's).
    BotsStore.shared.reset()
    // An account project scope is the last account's project.
    clearAccountProjectScope()
    // The last account's ADE Cloud computers and wake messages go too.
    setCloudMachines([])
    cloudAccountMachineKeys = nil
    clearCloudWakeFailures()
  }

  /// Seeds fresh cloud instances returned by `GET /cloud/bootstrap` so the
  /// immediate follow-up `readCloudServer()` skips a duplicate `GET /cloud/instances`.
  func seedBootstrappedCloudInstances(
    _ instances: [CloudServerInstance]?,
    instancesError: Bool,
    owner: AccountPairingAuthorization
  ) {
    guard AccountService.shared.isPairingCommitAuthorized(owner) else { return }
    guard !instancesError, let instances else { return }
    bootstrappedCloudInstances = instances
    bootstrappedCloudInstancesAt = Date()
  }

  /// Reads the account's ADE Cloud computers and their saved chats from the
  /// account server, unless it was read in the last 30 seconds.
  func refreshCloudServerIfStale(force: Bool = false) {
    guard cloudServerReadTask == nil, AccountService.shared.isSignedIn else { return }
    let latestMark = [cloudServerReadAt, cloudServerReadCompletedAt].compactMap { $0 }.max()
    if !force, let at = latestMark, Date().timeIntervalSince(at) < Self.cloudServerReadFloor { return }
    cloudServerReadAt = Date()
    cloudServerReadTask = Task { @MainActor [weak self] in
      await self?.readCloudServer(force: force)
      // A cancelled read (an account change) leaves a newer read in place.
      if !Task.isCancelled {
        self?.cloudServerReadCompletedAt = Date()
        self?.cloudServerReadTask = nil
      }
    }
  }

  /// Reads the account's ADE Cloud computers and state now and waits for the answer (a launch's new computer, a
  /// rate the server just moved); a read already out ends first, since it may predate the change.
  func refreshCloudServerInstances() async {
    // A read already out may have started before the launch: let it end, then read again.
    await cloudServerReadTask?.value
    refreshCloudServerIfStale(force: true)
    await cloudServerReadTask?.value
  }

  /// The server deleted this lane and its saved chats: they leave the lists
  /// now, and a read that started before the delete can't bring them back.
  /// `onlyChats`: a move deleted only these saved chats (by chat id) of the
  /// lane's computer `machineKey`; the lane's other saved chats stay listed.
  func noteCloudLaneDeleted(_ laneId: String, onlyChats: Set<String>? = nil, machineKey: String? = nil) {
    cloudLaneDeleteTick &+= 1
    let gone: (CloudSavedChatRow) -> Bool
    if let onlyChats {
      for chatId in onlyChats {
        cloudDeletedLaneTicks[Self.deletedChatKey(machineKey: machineKey, chatId: chatId)] = cloudLaneDeleteTick
      }
      gone = { row in onlyChats.contains(row.chatId) && (machineKey == nil || row.machineKey == machineKey) }
    } else {
      cloudDeletedLaneTicks[laneId] = cloudLaneDeleteTick
      gone = { $0.laneId == laneId }
    }
    guard cloudSavedChats.contains(where: gone) else { return }
    cloudSavedChats.removeAll(where: gone)
    objectWillChange.send()
    resolveCloudMachineKeys()
  }

  /// Settles or unsettles a saved DAEX Cloud chat on the account server when
  /// its computer is deleted or not connected (ADE-325), without waking it.
  /// Returns `true` when handled via the account server.
  func settleSavedCloudChatIfApplicable(sessionId: String, settled: Bool) async throws -> Bool {
    guard let index = cloudSavedChats.firstIndex(where: { $0.chatId == sessionId }) else { return false }
    let row = cloudSavedChats[index]
    let machineKey = row.machineKey
    // If a live connected machine owns this chat right now, let the live RPC path handle it.
    // `focusedMachineKey` is a fleet key (`machine:<device>`); the row carries the
    // account machine key, so compare through the account key.
    let computerDeleted = row.computer?.isDeleted == true
    let focusedAccountKey = focusedMachineKey.flatMap { cloudAccountMachineKey(fleetKey: $0) }
    let hasLiveHost = !computerDeleted
      && focusedAccountKey?.lowercased() == machineKey.lowercased()
      && connectionState == .connected
    if hasLiveHost { return false }
    guard let client = await cloudServerClient() else { return false }
    let result = try await client.settleSavedChats(machineKey: machineKey, chatIds: [sessionId], settled: settled)
    if result.chatIds.contains(sessionId) {
      for i in cloudSavedChats.indices where cloudSavedChats[i].chatId == sessionId && cloudSavedChats[i].machineKey.lowercased() == machineKey.lowercased() {
        cloudSavedChats[i].settledAt = result.settledAt
      }
      objectWillChange.send()
      resolveCloudMachineKeys()
      return true
    }
    // The account named no change: already in the asked-for state, or the row
    // moved. Only an already-asked-for row is handled here; otherwise the live
    // command gets its chance rather than reporting a settle that never landed.
    return settled ? row.settledAt != nil : row.settledAt == nil
  }

  /// The `cloudDeletedLaneTicks` key of one deleted saved chat; lane keys are plain lane ids.
  private static func deletedChatKey(machineKey: String?, chatId: String) -> String {
    "chat:\(machineKey ?? "")/\(chatId)"
  }

  /// The newest delete that covers the row: its lane's, or its own chat's
  /// (by machine, or with no machine). An older lane delete must not hide a
  /// newer chat delete.
  private func deletedTick(of row: CloudSavedChatRow) -> UInt64? {
    [
      row.laneId.flatMap { cloudDeletedLaneTicks[$0] },
      cloudDeletedLaneTicks[Self.deletedChatKey(machineKey: row.machineKey, chatId: row.chatId)],
      cloudDeletedLaneTicks[Self.deletedChatKey(machineKey: nil, chatId: row.chatId)],
    ].compactMap { $0 }.max()
  }

  private func readCloudServer(force: Bool) async {
    guard let client = await cloudServerClient(),
          let owner = AccountService.shared.currentPairingAuthorization else { return }
    // Lanes deleted after this tick are newer than this read's answer.
    let startTick = cloudLaneDeleteTick
    // The account's state (hours, deleting soon, lanes without a computer)
    // reads beside the computers, on the same trigger.
    let instancesReadStartedAt = Date()
    async let accountState: Void = AccountCloudStore.shared.refresh(client: client, owner: owner, force: force)
    let instances: [CloudServerInstance]?
    if !force,
       let seeded = bootstrappedCloudInstances,
       let seededAt = bootstrappedCloudInstancesAt,
       Date().timeIntervalSince(seededAt) < 10 {
      instances = seeded
      bootstrappedCloudInstances = nil
      bootstrappedCloudInstancesAt = nil
    } else {
      if force {
        bootstrappedCloudInstances = nil
        bootstrappedCloudInstancesAt = nil
      }
      do {
        instances = try await client.instances()
        if let seededAt = bootstrappedCloudInstancesAt, seededAt <= instancesReadStartedAt {
          bootstrappedCloudInstances = nil
          bootstrappedCloudInstancesAt = nil
        }
      } catch CloudServerClient.Failure.noAccess {
        instances = []
      } catch {
        // No answer (a server with no provider, the network): the saved chats
        // still list; the last list stays for a wake.
        cloudServerLog.error("cloud_server read=instances failed error=\(String(describing: error), privacy: .public)")
        instances = nil
      }
    }
    let chats: [CloudSavedChatRow]?
    do {
      chats = try await client.savedChats()
    } catch CloudServerClient.Failure.noAccess {
      chats = []
    } catch {
      cloudServerLog.error("cloud_server read=chats failed error=\(String(describing: error), privacy: .public)")
      chats = nil
    }
    // The open project's at-rest view (its CLI and shell copies, Git counts)
    // in one read. An older server answers 404 and today's rows stay.
    if let origin = cloudProjectOrigin {
      await CloudAtRestStore.shared.refreshOverview(origin: origin, client: client)
    }
    await accountState
    // An account switch while it read: the answer is the old account's.
    guard !Task.isCancelled, AccountService.shared.isPairingCommitAuthorized(owner) else { return }
    cloudServerLastReadFailed = instances == nil
    if instances != nil, !cloudServerReadFinished {
      // Views that tell own computers from cloud ones read again now. A
      // failed read leaves it unset: an unknown computer is not yet the
      // person's own.
      cloudServerReadFinished = true
      objectWillChange.send()
    }
    if let instances {
      let kept = await cloudInstancesAfterList(previous: cloudServerInstances, listed: instances) { id in
        await Self.cloudOwnRead(client, instanceId: id)
      }
      guard !Task.isCancelled, AccountService.shared.isPairingCommitAuthorized(owner) else { return }
      cloudServerInstances = kept
      // Note these computers as ADE Cloud: every machine row names them "ADE Cloud".
      CloudLaneComputerLabels.noteServerInstances(cloudServerInstances)
      // The focused cloud computer is no longer on the account server (not
      // listed, or kept as deleted after its own read): the
      // account's machine list still names it until it reads again, and that
      // read is how the phone leaves it (`resolveCloudMachineKeys`).
      if let focusedKey = focusedMachineKey, isCloudFleetKey(focusedKey),
         cloudServerInstance(fleetKey: focusedKey)?.isGone ?? true,
         AccountService.shared.machine(forFleetKey: focusedKey) != nil,
         // Once per gone computer: a list that still names it never loops the reads.
         cloudJoinedKeysAsked.insert("gone:\(focusedKey)").inserted {
        Task { await AccountService.shared.loadMachines() }
      }
      // A computer joined the account since its machine list was read (a
      // queue's new computer for a deleted one's lane): without that list its
      // chats read as a deleted computer's. Read it again, once per computer.
      let account = AccountService.shared
      if account.machinesState == .loaded {
        let joined = cloudJoinedMachineKeys(kept, accountMachineKeys: account.machines.map(\.machineKey)).subtracting(cloudJoinedKeysAsked)
        if !joined.isEmpty {
          cloudJoinedKeysAsked.formUnion(joined)
          Task { await AccountService.shared.loadMachines() }
        }
      }
    }
    if let chats {
      cloudSavedChats = chats.filter { row in
        guard let tick = deletedTick(of: row) else { return true }
        return tick <= startTick
      }
      // The deletes this read started after are the server's answer now.
      cloudDeletedLaneTicks = cloudDeletedLaneTicks.filter { $0.value > startTick }
    }
    guard instances != nil || chats != nil else { return }
    // Every computer that saves chats is an ADE Cloud computer: its work
    // always lists. A connected computer's cloud list says the same.
    // `resolveCloudMachineKeys` adds the computers named here to the list.
    if instances?.isEmpty == true, chats?.isEmpty == true, cloudAccountMachineKeys == nil {
      setCloudMachines([])
    } else {
      resolveCloudMachineKeys()
    }
    machineFleet?.cloudServerChanged()
    probeFocusedLinkIfCloudComputerRests()
    leaveDeletedFocusedCloudComputer()
  }

  /// Every fleet key that has left this phone's ADE Cloud computer set (a
  /// deleted computer, or one before this build). Only grows (capped): the
  /// live set drops a deleted computer, and this is how the phone still knows
  /// the focused machine was one.
  static let seenCloudFleetKeysDefaultsKey = "ade.cloudFleetKeysSeen.v1"

  func rememberSeenCloudFleetKeys(_ keys: Set<String>) {
    guard !keys.isEmpty else { return }
    var seen = UserDefaults.standard.stringArray(forKey: Self.seenCloudFleetKeysDefaultsKey) ?? []
    let fresh = keys.subtracting(seen).sorted()
    guard !fresh.isEmpty else { return }
    seen.append(contentsOf: fresh)
    // Bounded, but never past the focused machine: it is the one the
    // deleted-computer check needs.
    if seen.count > 500 {
      let focused = focusedMachineKey.flatMap { seen.contains($0) ? $0 : nil }
      seen = Array(seen.suffix(500))
      if let focused, !seen.contains(focused) { seen.append(focused) }
    }
    UserDefaults.standard.set(seen, forKey: Self.seenCloudFleetKeysDefaultsKey)
  }

  /// Drops fleet keys the server shows are the person's own machines from
  /// the seen record. True when one was there.
  @discardableResult
  func forgetSeenCloudFleetKeys(_ keys: Set<String>) -> Bool {
    guard !keys.isEmpty else { return false }
    let seen = UserDefaults.standard.stringArray(forKey: Self.seenCloudFleetKeysDefaultsKey) ?? []
    let kept = seen.filter { !keys.contains($0) }
    guard kept.count != seen.count else { return false }
    UserDefaults.standard.set(kept, forKey: Self.seenCloudFleetKeysDefaultsKey)
    return true
  }

  /// The focused machine was an ADE Cloud computer the account has since
  /// deleted: this phone saw it as one, and the account's computers no
  /// longer include it. Its cached lanes and chats belong to a computer
  /// that is gone, so they are not listed.
  var focusedIsDeletedCloudComputer: Bool {
    guard let focusedKey = focusedMachineKey, !cloudMachineFleetKeys.contains(focusedKey) else { return false }
    return (UserDefaults.standard.stringArray(forKey: Self.seenCloudFleetKeysDefaultsKey) ?? []).contains(focusedKey)
  }

  /// The deleted focused computers this launch has left. Once left (and no
  /// longer linked), `forgetDeletedCloudComputerPairings` forgets that pairing
  /// too, focused or not.
  @MainActor enum DeletedFocusedCloudComputer { static var left: Set<String> = [] }

  /// The project open on this phone was on an ADE Cloud computer the account
  /// has since deleted (its lane was deleted, here or on another device). A
  /// cold start restored it with its cached lanes, which read as if it were
  /// only offline: show the Hub instead, where the project opens elsewhere.
  /// Checked on every account list and cloud read, so a check that cannot
  /// tell yet (still connected, list not loaded) is simply made again. An
  /// offline computer of the person's own is never left this way (it was
  /// never an ADE Cloud computer).
  func leaveDeletedFocusedCloudComputer() {
    let account = AccountService.shared
    guard let focusedKey = focusedMachineKey,
          account.machinesState == .loaded,
          account.machine(forFleetKey: focusedKey) == nil,
          focusedIsDeletedCloudComputer
    else { return }
    // The relay can hold a deleted computer's link half-open: prove it is
    // gone first. The drop calls this again.
    if connectionState == .connected {
      probeFocusedLinkIfCloudComputerRests()
      return
    }
    // Once per computer per launch: a person who opens it again stays.
    guard DeletedFocusedCloudComputer.left.insert(focusedKey).inserted else { return }
    // Another live computer takes the focus (its projects stay on the Hub);
    // with none, the Hub shows instead of the deleted computer's lanes.
    if let next = machineFleet?.machines.first(where: { $0.state == .live && !isCloudFleetKey($0.machineKey) })?.machineKey {
      cloudServerLog.notice("cloud_server focused_computer=deleted action=focus_live_machine")
      Task { @MainActor [weak self] in
        // The deleted computer is no longer focused: drop its pairing.
        guard await self?.switchFocus(toMachineKey: next) == true else { return }
        self?.forgetDeletedCloudComputerPairings()
      }
    } else {
      if !projectHubPresented, activeAccountProjectId == nil {
        cloudServerLog.notice("cloud_server focused_computer=deleted action=show_hub")
        showProjectHub()
      }
      // Its pairing goes too, or it reconnects to a computer that is gone.
      forgetDeletedCloudComputerPairings()
    }
  }

  /// One computer's own read (`GET /cloud/instances/:id`): 404 is gone; no
  /// answer is unknown.
  static func cloudOwnRead(_ client: CloudServerClient, instanceId: String) async -> CloudInstanceOwnRead {
    do {
      return .found(try await client.instance(instanceId))
    } catch CloudServerClient.Failure.noAccess {
      return .gone
    } catch {
      cloudServerLog.error("cloud_server read=instance failed error=\(String(describing: error), privacy: .public)")
      return .unknown
    }
  }

  /// Wakes an ADE Cloud computer through the account server, with no other
  /// computer: finds it by its machine key and asks the server to start it.
  /// `name` is the computer's name for the failure message.
  func wakeCloudMachineThroughServer(machineKey: String, name: String) async -> CloudWakeResult {
    guard let client = await cloudServerClient(),
          let owner = AccountService.shared.currentPairingAuthorization
    else { return .failed("Sign in to \(Brand.name) to wake \(name).") }
    var listed = false
    let previous = cloudServerInstances
    do {
      let instances = try await client.instances()
      listed = true
      // A list without it is not its delete: the earlier list's copy stays
      // until its own read answers 404 or deleted, and it wakes from there.
      let kept = await cloudInstancesAfterList(previous: previous, listed: instances) { id in
        await Self.cloudOwnRead(client, instanceId: id)
      }
      // An account change while it read: the list is the old account's.
      guard AccountService.shared.isPairingCommitAuthorized(owner) else { return .skipped }
      cloudServerInstances = kept
      guard let box = kept.first(where: { $0.machineKey == machineKey }) else {
        return .failed("\(name) is no longer on this account's \(Brand.cloudName).")
      }
      if box.isAwake || box.isComingUp { return .started }
      // The server refuses a suspended computer itself.
      if box.pastDue { return .failed("\(name) can't wake: the \(Brand.cloudName) bill is past due.") }
      try await client.start(instanceId: box.id)
      noteCloudWakeRequested(accountMachineKey: machineKey)
      return .started
    } catch let failure as CloudServerClient.Failure {
      switch failure {
      case .noAccess:
        // After a good list, a 404 is the computer, not the account.
        return .failed(listed
          ? "\(name) is no longer on this account's \(Brand.cloudName)."
          : "This account has no \(Brand.cloudName) access, so \(name) can't wake.")
      case .unauthorized: return .failed("\(Brand.cloudName) did not accept this sign-in. Sign in again to wake \(name).")
      // The server said no and why (blocked, out of hours, too many awake): its sentence.
      case .refused(_, let message): return .failed(message)
      case .computerLimit(let limit): return .failed(limit.headline)
      case .transport: return .failed("\(Brand.cloudName) did not answer. Check the connection and try again.")
      case .unreadable: return .failed("\(Brand.cloudName) sent an answer this app can't read.")
      case .server(let status, let message):
        return .failed(message ?? "\(Brand.cloudName) could not wake \(name) (error \(status)).")
      }
    } catch {
      return .failed("\(Brand.cloudName) did not answer. Check the connection and try again.")
    }
  }

  // MARK: Rows of a computer this phone holds no link to

  /// The fleet key and name of each ADE Cloud computer with saved chats or a
  /// lane that this phone has no connection to, with the rows its saved
  /// copies give. `skip` holds the keys the fleet already lists.
  func restingCloudMachineRows(skip: Set<String>) -> [(fleetKey: String, name: String, projects: [RemoteRosterProject])] {
    // Indexed once per pass: an account with hundreds of cloud lanes must
    // not scan every list for every computer.
    var accountByKey: [String: AccountMachine] = [:]
    for machine in AccountService.shared.machines { accountByKey[machine.machineKey] = machine }
    var byMachine: [String: [CloudSavedChatRow]] = [:]
    for row in cloudSavedChats { byMachine[row.machineKey, default: []].append(row) }
    var laneOnly: [String: CloudServerInstance] = [:]
    var cloudKeys = Set<String>()
    for box in cloudServerInstances {
      guard let key = box.machineKey else { continue }
      cloudKeys.insert(key.lowercased())
      guard box.laneId != nil, box.projectOrigin != nil else { continue }
      laneOnly[key] = box
    }
    var out: [(fleetKey: String, name: String, projects: [RemoteRosterProject])] = []
    for machineKey in Set(byMachine.keys).union(laneOnly.keys).sorted() {
      // Only an ADE Cloud computer, live or deleted. A copy that moved to one
      // of the person's own machines (a lane moved off a sleeping computer)
      // has no computer on the server (`computer: null`): its machine lists
      // its own lanes, and a machine removed from the account is not a
      // deleted ADE Cloud computer. An older server sends no field and
      // decides nothing here.
      guard cloudKeys.contains(machineKey.lowercased())
        || byMachine[machineKey]?.allSatisfy(\.savedByNoCloudComputer) != true
      else { continue }
      let fleetKey: String
      if let machine = accountByKey[machineKey], let deviceId = nonEmptyTrimmed(machine.deviceId) {
        fleetKey = HiddenMachineStore.fleetKey(deviceId: deviceId)
        guard !HiddenMachineStore.shared.isHidden(identity: deviceId.lowercased()) else { continue }
      } else {
        // A computer that left the account (deleted): its saved chats still
        // list, read from the server, and a send continues them on a new
        // computer through the server's queue.
        guard byMachine[machineKey]?.isEmpty == false else { continue }
        fleetKey = cloudSavedFleetKey(accountMachineKey: machineKey)
      }
      guard !skip.contains(fleetKey), fleetKey != focusedMachineKey else { continue }
      let projects = cloudSavedRosterProjects(
        rows: byMachine[machineKey] ?? [],
        box: laneOnly[machineKey],
        sessions: CloudAtRestStore.shared.sessions(machineKey: machineKey)
      )
      guard !projects.isEmpty else { continue }
      // ADE Cloud is one machine to the person: never a computer's own name.
      out.append((fleetKey, ADECloudMachine.name, projects))
    }
    return out
  }

  /// Every lane the phone lists for a repository: the focused project's
  /// (when it is that repository) and each other machine's, ADE Cloud's
  /// resting lanes too. A new ADE Cloud lane picks a color none of them uses:
  /// its computer holds only that lane, so only a list of them all can tell
  /// the colors apart.
  func listedLanes(forOrigin origin: String) async -> [LaneSummary] {
    guard let identity = workRepoIdentity(originUrl: origin) else { return [] }
    let originHost = workRepoHost(originUrl: origin)
    var identities: Set<String> = [identity]
    if originHost == "github.com",
       let project = AccountProjectStore.shared.liveProjects.first(where: { accountProjectGitHubIdentities($0).contains(identity) }) {
      identities.formUnion(accountProjectGitHubIdentities(project))
    }
    var out: [LaneSummary] = []
    for machine in machineFleet?.listedMachines ?? [] {
      for project in machine.projects {
        if let projectIdentity = workRepoIdentity(originUrl: project.repoOriginUrl),
           identities.contains(projectIdentity),
           (projectIdentity == identity || workRepoHost(originUrl: project.repoOriginUrl) == originHost) {
          out.append(contentsOf: project.lanes.map { $0.asLaneSummary() })
        }
      }
    }
    if let activeProject,
       let activeIdentity = workRepoIdentity(owner: activeProject.repoOwner, name: activeProject.repoName),
       identities.contains(activeIdentity) {
      out.append(contentsOf: (try? await fetchLanes()) ?? [])
    }
    return out
  }

  /// The open project's cloud lanes, one row each, for a new chat on an
  /// existing cloud lane. Ids are namespaced to each lane's own computer
  /// (`workRemoteLaneId`). A cloud computer's main checkout is left out.
  func cloudLanesForActiveProject() -> [LaneSummary] {
    var seen = Set<String>()
    var out: [LaneSummary] = []
    for repo in listedRemoteReposForActiveProject() where isCloudFleetKey(repo.machineKey) {
      for lane in repo.lanes where lane.laneType != "primary" && lane.id != "saved-chats" {
        guard seen.insert(lane.id).inserted else { continue }
        var summary = lane.asLaneSummary()
        summary.id = workRemoteLaneId(machineKey: repo.machineKey, laneId: lane.id)
        out.append(summary)
      }
    }
    return out
  }

  /// Before opening a chat a launch just started: the server's list and the
  /// account's machines, both fresh. The launch made a new computer, and a
  /// machine list from before it would route the chat to a "deleted" copy.
  func readCloudForLaunchedChat() async {
    async let machines: Void = AccountService.shared.loadMachines()
    // A read already out may have started before the launch: it ends, then a new one runs.
    await refreshCloudServerInstances()
    await machines
  }

  /// The gate for a launch's new computer. The chat a cloud launch started
  /// runs on its lane's new computer, which this phone never paired, and its
  /// project copy is not in the account list read at the last foreground.
  /// So the gate reads the account again (each read started after the launch
  /// ran), pairs the computer once, keeps it in the connected set, and waits
  /// for a live link that reaches that very computer and for its roster to
  /// list the chat in the tabs' project. A launched computer is a fleet
  /// machine: it never becomes the focused one (`loadProfile` skips cloud
  /// pairings). Each end is a named outcome the launch page shows with a
  /// button; no wait is silent. `wake`: the person tapped Wake, so an asleep
  /// computer is woken and given the time it needs to start. `onPhase` says
  /// what the gate waits on now.
  func connectLaunchedCloudComputer(
    instanceId: String,
    chatId: String?,
    origin: String?,
    wake: Bool = false,
    onPhase: @escaping @MainActor (CloudLaunchConnectPhase) -> Void = { _ in }
  ) async -> CloudLaunchConnectOutcome {
    onPhase(.reading)
    async let projects: Void = AccountProjectStore.shared.refresh()
    let readAnswered = await readCloudForPull()
    await projects
    guard let accountKey = cloudServerInstances.first(where: { $0.id == instanceId })?.machineKey else {
      let outcome: CloudLaunchConnectOutcome = readAnswered ? .computerGone : .accountUnread
      cloudServerLog.notice("cloud_launch connect=launched_computer outcome=\(outcome.traceName, privacy: .public)")
      return outcome
    }
    resolveCloudMachineKeys()
    let fleetKey = cloudFleetKey(accountMachineKey: accountKey)
    let launchProject = accountProject(forLaunchOrigin: origin)
    // The fleet never dials the focused machine. A launch's computer is not
    // made the focused one by this build, so only a computer the person
    // focused themselves (or that an older build promoted) gets here: its own
    // link carries it, dialed once as the person's request, with no project
    // switch and no change to the session's automatic reconnects.
    let focused = fleetKey == focusedMachineKey
    guard focused || machineFleet != nil else { return finishLaunchGate(.notAnswering, fleetKey: fleetKey, chatId: chatId) }
    let shares = Self.otherLiveMachineShares(fleetKey: fleetKey, accountMachineKey: accountKey)
    let name = machineFleet?.machine(for: fleetKey)?.name ?? "The cloud computer"
    let waking = wake && !shares ? await beginCloudWakeIfAsleep(fleetKey: fleetKey) : false
    defer { if waking { endCloudWake(fleetKey: fleetKey) } }
    if focused, !shares {
      await dialFocusedLinkForPerson()
    } else if !shares, let machine = machineFleet?.machine(for: fleetKey) {
      // A link that stopped retrying or asked for attention: Try again means now.
      var stuck = machine.gaveUp
      if case .needsAttention = machine.state { stuck = true }
      if stuck { machineFleet?.retry(machineKey: fleetKey) }
    }
    var paired = focused || hasSavedFleetPairing(fleetKey)
    var pairingFailure: String?
    let clock = ContinuousClock()
    var nextPair = clock.now
    let connectBy = clock.now.advanced(by: waking ? cloudWakeWait(fleetKey: fleetKey) : Self.launchedComputerConnectTimeout)
    var listBy: ContinuousClock.Instant?
    var lastPhase: CloudLaunchConnectPhase?
    while true {
      if Task.isCancelled { return finishLaunchGate(.cancelled, fleetKey: fleetKey, chatId: chatId) }
      var look = CloudLaunchGateLook(sharesFleetKey: shares, focused: focused, paired: paired, pairingFailure: pairingFailure)
      if focused {
        look.live = connectionState == .connected && focusedMachineKey == fleetKey
        look.reachesAccountKey = look.live && routeReaches(currentAddress, accountMachineKey: accountKey)
      } else if let fleet = machineFleet {
        look.pinned = fleet.isPinned(fleetKey)
        look.live = fleet.isLive(fleetKey)
        look.reachesAccountKey = look.live && routeReaches(fleet.connection(for: fleetKey)?.liveAddress, accountMachineKey: accountKey)
      }
      if look.live, look.reachesAccountKey, let chatId {
        look.chatListed = focused
          ? localSession(id: chatId) != nil
          : listedRemoteChat(sessionId: chatId)?.repo.machineKey == fleetKey
        // A cloud computer with no live roster yet lists the account's saved
        // rows (MachineFleet `cloudMachineProjects`); those never count.
        look.chatInLiveRoster = focused
          ? look.chatListed == true
          : machineFleet?.connection(for: fleetKey)?.rosterProjects.contains { $0.chats.contains { $0.id == chatId } } == true
        look.tabsShowLaunchProject = launchProject.map { project in
          focused
            ? activeProjectId != nil && accountProjectForActiveProject()?.id == project.id
            : activeAccountProjectForCloud?.id == project.id
        }
        look.launchProject = launchProject.map { CloudLaunchProjectRef(accountProjectId: $0.id, name: $0.name) }
        if listBy == nil { listBy = clock.now.advanced(by: Self.launchedChatListTimeout) }
      }
      let step = CloudLaunchGate.next(
        look,
        connectTimedOut: clock.now >= connectBy,
        listTimedOut: listBy.map { clock.now >= $0 } ?? false
      )
      let phase: CloudLaunchConnectPhase
      switch step {
      case .done(let outcome):
        return finishLaunchGate(outcome, fleetKey: fleetKey, chatId: chatId)
      case .pair:
        phase = .pairing
        if clock.now >= nextPair {
          nextPair = clock.now.advanced(by: .seconds(3))
          if lastPhase != phase { onPhase(phase); lastPhase = phase }
          switch await pairRestingCloudMachine(fleetKey: fleetKey, name: name, waking: waking, waitsForStart: waking) {
          case .started: paired = true
          case .failed(let message): pairingFailure = message
          case .skipped:
            // Paired meanwhile (the project's auto-pairing), or not up yet.
            paired = hasSavedFleetPairing(fleetKey)
            if !paired { await AccountService.shared.loadMachines() }
          }
          continue
        }
      case .pin:
        machineFleet?.markConnected(machineKey: fleetKey)
        continue
      case .waitForLink:
        phase = .connecting
      case .waitForList:
        phase = .listing
      }
      if lastPhase != phase { onPhase(phase); lastPhase = phase }
      try? await Task.sleep(for: .milliseconds(250))
    }
  }

  /// The gate's last line: the outcome, and for a fleet computer what its
  /// roster held (how many projects, whether one matched the tabs' project,
  /// whether any project lists the chat).
  private func finishLaunchGate(_ outcome: CloudLaunchConnectOutcome, fleetKey: String, chatId: String?) -> CloudLaunchConnectOutcome {
    let roster = machineFleet?.connection(for: fleetKey)?.rosterProjects ?? []
    let matched = listedRemoteReposForActiveProject().contains { $0.machineKey == fleetKey }
    let anyProjectLists = chatId.map { id in roster.contains { $0.chats.contains { $0.id == id } } } ?? false
    cloudServerLog.notice("cloud_launch connect=launched_computer outcome=\(outcome.traceName, privacy: .public) focused=\(fleetKey == self.focusedMachineKey, privacy: .public) roster_projects=\(roster.count, privacy: .public) tabs_project_matched=\(matched, privacy: .public) chat_in_roster=\(anyProjectLists, privacy: .public)")
    if outcome != .ready {
      CrashReporting.breadcrumb("cloud_launch", message: "connect_\(outcome.traceName)", data: [:])
    }
    return outcome
  }

  /// The account project a launch belongs to, by its origin (`host/owner/name`).
  private func accountProject(forLaunchOrigin origin: String?) -> AccountProject? {
    guard let origin = nonEmptyTrimmed(origin)?.lowercased() else { return nil }
    return AccountProjectStore.shared.liveProjects.first { "\($0.host)/\($0.owner)/\($0.name)".lowercased() == origin }
  }

  /// The person tapped Open on a launch whose chat lists in another project:
  /// the tabs open it. A computer the person focused lists its chats from its
  /// own copy; a fleet computer's chats list in the account project's scope.
  func openProjectOfLaunchedChat(accountProjectId: String, instanceId: String) {
    guard let project = AccountProjectStore.shared.liveProjects.first(where: { $0.id == accountProjectId }) else { return }
    if let accountKey = cloudServerInstances.first(where: { $0.id == instanceId })?.machineKey,
       cloudFleetKey(accountMachineKey: accountKey) == focusedMachineKey {
      let copyIds = Set(project.copies.filter { $0.machineKey == accountKey }.map(\.checkoutId))
      if let copy = projects.first(where: { copyIds.contains($0.id) }) {
        selectProject(copy, accountProjectId: project.id)
        return
      }
    }
    openAccountProjectScope(project.id)
  }

  /// Whether another online account machine maps to `fleetKey` (two
  /// computers that report one device id).
  private static func otherLiveMachineShares(fleetKey: String, accountMachineKey: String) -> Bool {
    AccountService.shared.machines.contains { machine in
      guard machine.online, machine.machineKey.lowercased() != accountMachineKey.lowercased(),
            let deviceId = nonEmptyTrimmed(machine.deviceId) else { return false }
      return HiddenMachineStore.fleetKey(deviceId: deviceId) == fleetKey
    }
  }

  /// Whether a link's route `address` is the computer `accountMachineKey`:
  /// a relay route names its machine key; a direct route must be an address
  /// that computer published.
  private func routeReaches(_ address: String?, accountMachineKey: String) -> Bool {
    guard let address = nonEmptyTrimmed(address) else { return false }
    let key = accountMachineKey.lowercased()
    if syncIsFullWebSocketRoute(address) {
      return syncRelayMachineKey(from: address)?.split(separator: "/").last?.lowercased() == key
    }
    guard let machine = AccountService.shared.machines.first(where: { $0.machineKey.lowercased() == key }),
          let host = syncEndpointHost(address)?.lowercased() else { return false }
    return machine.reachableEndpoints.contains { endpoint in
      guard endpoint.kind != .relay else { return false }
      return (nonEmptyTrimmed(endpoint.host) ?? endpoint.url.flatMap(syncEndpointHost))?.lowercased() == host
    }
  }

  /// How long a launch's new computer may take to answer its first connect.
  private static let launchedComputerConnectTimeout: Duration = .seconds(45)
  /// How long its roster may take to list the chat once the link is live.
  private static let launchedChatListTimeout: Duration = .seconds(15)

  /// A pull on Lanes or Work: the account's machines and ADE Cloud computers
  /// read again, so a computer made since the last look (from the web,
  /// another phone, New computer) lists in the same pull. A read already out
  /// may have started before it existed, so it ends and a new one runs. The
  /// fleet publishes on the main queue after the reads; this returns once
  /// those publishes ran. False when either read got no answer.
  func readCloudForPull() async -> Bool {
    async let machines: Void = AccountService.shared.loadMachines()
    // `startingNow`: a read already out may have started before a new project
    // copy was published; join it, then run one that starts after this pull.
    async let projects: Void = AccountProjectStore.shared.refresh(startingNow: true)
    await refreshCloudServerInstances()
    await machines
    await projects
    for _ in 0..<2 {
      await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in DispatchQueue.main.async { done.resume() } }
    }
    if case .unreachable = AccountService.shared.machinesState { return false }
    return !cloudServerLastReadFailed
  }

  /// The fleet key of a saved chat's computer that left the account: no
  /// device id names it, so its account machine key does.
  func cloudSavedFleetKey(accountMachineKey: String) -> String {
    ADECloudMachine.savedFleetKeyPrefix + accountMachineKey.lowercased()
  }

  /// The account machine key behind an ADE Cloud fleet key: the account's
  /// machine, or a computer that left the account (`cloudSavedFleetKey`).
  func cloudAccountMachineKey(fleetKey: String) -> String? {
    if fleetKey.hasPrefix(ADECloudMachine.savedFleetKeyPrefix) {
      return String(fleetKey.dropFirst(ADECloudMachine.savedFleetKeyPrefix.count))
    }
    if let machineKey = AccountService.shared.machine(forFleetKey: fleetKey)?.machineKey {
      if cloudMachineFleetKeys.contains(fleetKey), cloudAccountKeyByFleetKey[fleetKey] != machineKey {
        cloudAccountKeyByFleetKey[fleetKey] = machineKey
      }
      return machineKey
    }
    return cloudAccountKeyByFleetKey[fleetKey]
  }

  /// Whether a fleet key names an ADE Cloud computer (asleep, awake or deleted).
  func isCloudFleetKey(_ fleetKey: String?) -> Bool {
    guard let fleetKey else { return false }
    return cloudMachineFleetKeys.contains(fleetKey) || fleetKey.hasPrefix(ADECloudMachine.savedFleetKeyPrefix)
  }

  /// An open chat of a deleted computer, once the computer that took its lane
  /// joined the account: the same chat on that computer (`cloudMovedSavedChat`).
  /// Nil for any other chat.
  func cloudMovedChatContext(sessionId: String, from context: WorkChatCrossProjectContext?) -> WorkChatCrossProjectContext? {
    guard let context, let fleetKey = context.machineKey,
          fleetKey.hasPrefix(ADECloudMachine.savedFleetKeyPrefix),
          let savedKey = cloudAccountMachineKey(fleetKey: fleetKey) else { return nil }
    var deviceIds: [String: String] = [:]
    for machine in AccountService.shared.machines {
      if let deviceId = nonEmptyTrimmed(machine.deviceId) { deviceIds[machine.machineKey.lowercased()] = deviceId }
    }
    guard let moved = cloudMovedSavedChat(chatId: sessionId, savedAccountKey: savedKey, chats: cloudSavedChats, deviceIdByMachineKey: deviceIds) else { return nil }
    return WorkChatCrossProjectContext(projectId: moved.projectId, projectRootPath: moved.projectRoot, displayName: context.displayName, machineKey: HiddenMachineStore.fleetKey(deviceId: moved.deviceId))
  }

  /// An open chat whose ADE Cloud computer was deleted while it showed: the
  /// same chat as Work lists it after the next read, under the computer's
  /// saved key, so the screen shows the deleted line and a send continues the
  /// chat on a new computer (then `cloudMovedChatContext` follows it there).
  func cloudDeletedChatContext(sessionId: String, fleetKey: String?, from context: WorkChatCrossProjectContext?) -> WorkChatCrossProjectContext? {
    guard let fleetKey, !fleetKey.hasPrefix(ADECloudMachine.savedFleetKeyPrefix),
          let accountKey = cloudAccountMachineKey(fleetKey: fleetKey)?.lowercased(),
          cloudAccountKeyByFleetKey[fleetKey] != nil,
          cloudComputerLeftAccount(fleetKey: fleetKey),
          let row = cloudSavedChats.first(where: { $0.chatId == sessionId && $0.machineKey.lowercased() == accountKey })
    else { return nil }
    return WorkChatCrossProjectContext(
      projectId: nonEmptyTrimmed(row.projectId) ?? context?.projectId ?? activeProjectId ?? "",
      projectRootPath: nonEmptyTrimmed(row.projectRoot) ?? context?.projectRootPath,
      displayName: context?.displayName ?? activeProject?.displayName ?? "",
      machineKey: cloudSavedFleetKey(accountMachineKey: accountKey)
    )
  }

  /// The computer a message to this account machine key's chat goes to: its
  /// own row, else (it was deleted) the live computer that took its lane.
  func cloudFollowedInstance(accountMachineKey: String) -> CloudServerInstance? {
    let key = accountMachineKey.lowercased()
    return cloudServerInstances.first { $0.machineKey?.lowercased() == key && !$0.isGone }
      ?? cloudLaneReplacementInstance(savedAccountKey: key, chats: cloudSavedChats, instances: cloudServerInstances)
  }

  /// The account server's row for the computer behind a fleet key.
  func cloudServerInstance(fleetKey: String?) -> CloudServerInstance? {
    guard let fleetKey, let accountKey = cloudAccountMachineKey(fleetKey: fleetKey) else { return nil }
    return cloudServerInstances.first { $0.machineKey?.lowercased() == accountKey.lowercased() }
  }

  /// Whether an ADE Cloud computer has left the account: the server marks it
  /// gone, or the last list (a good read) leaves it out. A failed read
  /// (offline, 5xx) never makes an unlisted computer gone; it may be one made
  /// since the last good read.
  func cloudComputerLeftAccount(fleetKey: String) -> Bool {
    if let instance = cloudServerInstance(fleetKey: fleetKey) { return instance.isGone }
    return cloudServerReadFinished && !cloudServerLastReadFailed
  }

  /// The `@` menu's entity rows for a chat whose ADE Cloud computer has no live
  /// link (asleep, or deleted), or nil for every other chat. A read never wakes
  /// a computer, so nothing here asks it: the rows come from what the phone
  /// already holds, as the desktop's `chatMentionMenu` builds them while the
  /// computer rests. The computer's chats and lanes as Work lists them (its
  /// saved copies), with the same ids its own menu gives, so a sent chip
  /// resolves on the computer once it is awake; and the account's machines.
  /// Terminals are left out (their processes do not outlast a sleep), and so
  /// are PRs (the phone holds no copy of the computer's own PR rows).
  func restingCloudChatMentionRows(sessionId: String, now: Date = Date()) -> [ChatMentionSuggestionRow]? {
    guard chatSendsThroughCloudAccount(sessionId: sessionId), let key = chatThreadKey(for: sessionId) else { return nil }
    let listed = machineFleet?.machine(for: key.machineKey)?.projects ?? []
    let all = listed.isEmpty ? cloudSavedRosterProjects(fleetKey: key.machineKey) : listed
    // The chat's own project, as the computer's menu answers for it.
    let own = all.filter { project in project.chats.contains { $0.id == key.sessionId } }
    let projects = own.isEmpty ? all : own
    var rows: [ChatMentionSuggestionRow] = []
    var seen = Set<String>()
    for project in projects {
      let lanes = project.lanes.filter { lane in
        // A cloud computer's main checkout is left out, as the lane lists do;
        // "saved-chats" is this phone's own bucket, not a lane of the computer.
        lane.laneType != "primary" && lane.id != "saved-chats"
      }
      let laneNames = Dictionary(project.lanes.map { ($0.id, $0.displayName) }, uniquingKeysWith: { first, _ in first })
      for chat in project.chats where chat.id != key.sessionId && chat.archived != true && isWorkChatToolType(chat.toolType) {
        guard seen.insert("chat:\(chat.id)").inserted else { continue }
        // As the computer writes it: lane · provider · status.
        let subtitle = [laneNames[chat.laneId], chat.providerKey, chat.status.rawValue]
          .compactMap { $0.flatMap { nonEmptyTrimmed($0) } }
          .joined(separator: " · ")
        rows.append(ChatMentionSuggestionRow(
          kind: "chat",
          id: chat.id,
          title: workMentionFirstLine(chat.title) ?? workMentionFirstLine(chat.preview, max: 60) ?? "Chat \(chat.id.prefix(8))",
          subtitle: subtitle.isEmpty ? nil : subtitle,
          lastActivityAt: chat.lastActivityAt.flatMap(workActivityTimestamp).map { $0.timeIntervalSince1970 * 1000 }
        ))
      }
      for lane in lanes where seen.insert("lane:\(lane.id)").inserted {
        rows.append(ChatMentionSuggestionRow(kind: "lane", id: lane.id, title: lane.displayName, subtitle: lane.branchRef, lastActivityAt: nil))
      }
    }
    let thisMachine = cloudAccountMachineKey(fleetKey: key.machineKey)
    rows.append(contentsOf: AccountService.shared.machines.map {
      workAccountMachineMentionRow($0, thisMachineKey: thisMachine, now: now)
    })
    return rows
  }

  /// Where a resting cloud chat's saved `@` menu is: its computer's account
  /// key, its project and its lane, from the chat's saved copy. Nil for a
  /// chat with a live link, or one saved with no repository.
  func restingCloudMentionAddress(sessionId: String) -> (machineKey: String, projectKey: String, laneId: String?)? {
    guard chatSendsThroughCloudAccount(sessionId: sessionId),
          let key = chatThreadKey(for: sessionId),
          let machineKey = cloudAccountMachineKey(fleetKey: key.machineKey),
          let row = cloudSavedChats.first(where: { $0.machineKey == machineKey && $0.chatId == key.sessionId }),
          let projectKey = row.projectKey.flatMap({ nonEmptyTrimmed($0) })
    else { return nil }
    return (machineKey, projectKey, row.laneId.flatMap { nonEmptyTrimmed($0) })
  }

  /// The saved copies of one ADE Cloud computer's account-server rows as roster
  /// projects, for a connection whose own roster is still empty.
  func cloudSavedRosterProjects(fleetKey: String) -> [RemoteRosterProject] {
    // A computer that left the account lists under its saved key.
    guard let machineKey = cloudAccountMachineKey(fleetKey: fleetKey) else { return [] }
    let box = cloudServerInstances.first { $0.machineKey == machineKey && $0.laneId != nil }
    return cloudSavedRosterProjects(
      rows: cloudSavedChats.filter { $0.machineKey == machineKey },
      box: box,
      sessions: CloudAtRestStore.shared.sessions(machineKey: machineKey)
    )
  }

  /// One roster project per repository: its lanes and its chats, as the
  /// computer last saved them. A lane computer with no saved chat still
  /// shows its lane. Rows with no repository are left out (they belong to no
  /// project's list).
  private func cloudSavedRosterProjects(rows: [CloudSavedChatRow], box: CloudServerInstance?, sessions: [CloudSessionRow] = []) -> [RemoteRosterProject] {
    var order: [String] = []
    var projects: [String: RemoteRosterProject] = [:]
    func project(for origin: String, projectId: String?, root: String?) -> RemoteRosterProject {
      if let existing = projects[origin] { return existing }
      order.append(origin)
      let name = origin.split(separator: "/").last.map(String.init) ?? origin
      return RemoteRosterProject(
        projectId: projectId ?? origin,
        rootPath: root,
        displayName: name,
        iconDataUrl: nil,
        lastOpenedAt: nil,
        booted: false,
        runningCount: 0,
        attentionCount: 0,
        lanes: [],
        chats: [],
        repoOriginUrl: origin
      )
    }
    for row in rows.sorted(by: { $0.updatedAt > $1.updatedAt }) {
      guard let origin = row.projectKey.flatMap({ nonEmptyTrimmed($0) })?.lowercased() else { continue }
      var entry = project(for: origin, projectId: nonEmptyTrimmed(row.projectId), root: nonEmptyTrimmed(row.projectRoot))
      let laneId = nonEmptyTrimmed(row.laneId) ?? "saved-chats"
      // The lane's color as its computer saved it with the chat (rows run newest first).
      let laneColor = laneId == "saved-chats" ? nil : row.laneColor
      if let index = entry.lanes.firstIndex(where: { $0.id == laneId }) {
        if entry.lanes[index].color == nil { entry.lanes[index].color = laneColor }
      } else {
        entry.lanes.append(RemoteRosterLane(id: laneId, name: nonEmptyTrimmed(row.laneName) ?? "Saved chats", color: laneColor, icon: nil, laneType: "worktree", branchRef: nil))
      }
      if !entry.chats.contains(where: { $0.id == row.chatId }) {
        let activity = nonEmptyTrimmed(row.lastActivityAt)
          ?? ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: row.updatedAt / 1000))
        // It waits on the person's answer, which wakes its computer. A deleted
        // computer took that card with it: the turn was stopped.
        let waiting = row.status == "waiting"
        let computerExists = row.computer?.isDeleted != true
        // A subagent chat files under its parent chat, as on the computer.
        let parent = nonEmptyTrimmed(row.parentChatId)
        entry.chats.append(RemoteRosterChat(
          id: row.chatId,
          laneId: laneId,
          spawnKind: parent == nil ? nil : AgentChatSpawnKind(wireValue: row.spawnKind ?? ""),
          orchestrationParentSessionId: parent,
          title: nonEmptyTrimmed(row.title) ?? "Saved chat",
          provider: row.provider,
          model: row.model,
          toolType: nonEmptyTrimmed(row.toolType) ?? "claude-chat",
          status: .idle,
          lastActivityAt: activity,
          settledAt: nonEmptyTrimmed(row.settledAt),
          // As on desktop: a chat that waits on the person reads Needs you, a
          // turn its computer's sleep or delete cut reads Stopped, and a turn
          // that died on an error reads Failed.
          attentionRequestedAt: waiting && computerExists ? activity : nil,
          lastTurnFailedAt: row.status == "failed" ? activity : nil,
          stoppedForRest: row.status == "interrupted" || (waiting && !computerExists) ? true : nil,
          savedSettings: row.settings
        ))
      }
      projects[origin] = entry
    }
    if let box, let laneId = box.laneId, let origin = box.projectOrigin {
      var entry = project(for: origin, projectId: nil, root: nil)
      if let index = entry.lanes.firstIndex(where: { $0.id == laneId }) {
        if entry.lanes[index].branchRef == nil { entry.lanes[index].branchRef = box.laneBranch }
        // The computer's lane name is current; a saved chat keeps the name the
        // lane had when the chat started (before a rename).
        if let current = box.laneName.flatMap({ nonEmptyTrimmed($0) }) { entry.lanes[index].name = current }
      } else {
        // No saved chat yet: the color the overview's saved copies give, if the project was read.
        let laneColor = CloudAtRestStore.shared.lane(machineKey: box.machineKey, laneId: laneId)?.laneColor
        entry.lanes.append(RemoteRosterLane(id: laneId, name: box.laneName ?? "Cloud lane", color: laneColor, icon: nil, laneType: "worktree", branchRef: box.laneBranch))
      }
      projects[origin] = entry
    }
    // The saved copies of its CLI and shell sessions: read-only rows. Their
    // ids never name a live session, so a tap opens the copy.
    for copy in sessions {
      guard let origin = copy.projectKey.flatMap({ nonEmptyTrimmed($0) }) else { continue }
      var entry = project(for: origin, projectId: nil, root: nil)
      let laneId = nonEmptyTrimmed(copy.laneId) ?? "saved-chats"
      let laneColor = laneId == "saved-chats" ? nil : copy.laneColor
      if let index = entry.lanes.firstIndex(where: { $0.id == laneId }) {
        if entry.lanes[index].color == nil { entry.lanes[index].color = laneColor }
      } else {
        entry.lanes.append(RemoteRosterLane(id: laneId, name: nonEmptyTrimmed(copy.laneName) ?? "Saved chats", color: laneColor, icon: nil, laneType: "worktree", branchRef: nil))
      }
      let rowId = cloudSessionCopyRowId(machineKey: copy.machineKey, sessionId: copy.sessionId)
      if !entry.chats.contains(where: { $0.id == rowId }) {
        entry.chats.append(RemoteRosterChat(
          id: rowId,
          laneId: laneId,
          title: nonEmptyTrimmed(copy.title) ?? (copy.isShell ? "Shell" : "CLI session"),
          provider: nil,
          model: nil,
          toolType: copy.isShell ? "shell" : (nonEmptyTrimmed(copy.toolType) ?? "cli"),
          status: copy.status == "running" ? .idle : .ended,
          lastActivityAt: nonEmptyTrimmed(copy.lastActivityAt)
            ?? ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: copy.updatedAt / 1000))
        ))
      }
      projects[origin] = entry
    }
    return order.compactMap { projects[$0] }
  }

  /// Opens a link to an ADE Cloud computer this phone never paired: wakes it
  /// through the account server, waits for the account to list it online,
  /// then pairs it next to the primary (the primary is never touched).
  /// `.skipped` when it is not one or the account changed meanwhile.
  ///
  /// `waking` says the phone just asked the computer to start. Its last
  /// heartbeat from before it slept can still read "online" for a while, and
  /// its ADE answers only once it is up, so a failed pairing is tried again
  /// (after a new heartbeat, a new address, or 15 s) until the wake time ends.
  /// `waitsForStart: false` (a read: connect, never wake) pairs only a
  /// computer the account lists online now, and else answers `.skipped`.
  func pairRestingCloudMachine(fleetKey: String, name: String, waking: Bool = false, waitsForStart: Bool = true) async -> CloudWakeResult {
    guard machineFleet?.connection(for: fleetKey) == nil,
          let accountKey = AccountService.shared.machine(forFleetKey: fleetKey)?.machineKey,
          cloudMachineFleetKeys.contains(fleetKey),
          let owner = AccountService.shared.currentPairingAuthorization
    else { return .skipped }
    func current() -> AccountMachine? {
      AccountService.shared.machines.first { $0.machineKey == accountKey }
    }
    let clock = ContinuousClock()
    let wakeWait = cloudWakeWait(fleetKey: fleetKey)
    let deadline = clock.now.advanced(by: wakeWait)
    var lastFailure: String?
    var lastAttempt: (at: ContinuousClock.Instant, signal: CloudPairingSignal)?
    while !Task.isCancelled {
      guard AccountService.shared.isPairingCommitAuthorized(owner) else { return .skipped }
      // A read: a computer that is not up has nothing to pair with. Waiting
      // here would read the account every 3 s and end in a false failure.
      if !waitsForStart, current()?.online != true { return .skipped }
      if let machine = current(), machine.online {
        let signal = CloudPairingSignal(machine)
        let due = lastAttempt.map { attempt in
          attempt.signal != signal || clock.now >= attempt.at.advanced(by: .seconds(15))
        } ?? true
        if due {
          lastAttempt = (clock.now, signal)
          cloudServerLog.notice("ADE_SYNC_TRACE cloud_pair attempt waking=\(waking) endpoints=\(machine.reachableEndpoints.count)")
          // The caller adds it to the connected set, after it checked that no
          // newer choice was made during the wait.
          switch await pairAccountMachineAlongsidePrimary(machine, authorization: owner, keepConnected: false) {
          case .success: return .started
          case .failure(let failure):
            lastFailure = failure.message
            cloudServerLog.notice("ADE_SYNC_TRACE cloud_pair failed reason=\(failure.message, privacy: .public)")
          }
          // Not woken by this open: the computer was up, so its answer stands.
          if !waking { break }
        }
      }
      guard clock.now < deadline, !Task.isCancelled else { break }
      try? await Task.sleep(for: .seconds(3))
      await AccountService.shared.loadMachines()
    }
    guard !Task.isCancelled, AccountService.shared.isPairingCommitAuthorized(owner) else { return .skipped }
    // A computer that is still starting is not a network problem on the
    // phone: say it did not answer, never the local-network advice.
    if waking || lastFailure == nil {
      return .failed(Self.cloudWakeTimeoutMessage(name: name, wait: wakeWait))
    }
    return .failed(lastFailure ?? "\(name) did not answer. Try again.")
  }
}

@MainActor
extension SyncService {
  /// Whether the account has a computer of the person's own: an account
  /// machine that is not one of the account's ADE Cloud computers. A chat
  /// on ADE Cloud from the phone is offered without one.
  func accountHasOwnComputer(_ machines: [AccountMachine]) -> Bool {
    let cloudKeys = adeCloudMachineKeys
    return machines.contains { !cloudKeys.contains($0.machineKey.lowercased()) }
  }

  /// Whether a machine key is one of the account's ADE Cloud computers.
  func isADECloudMachineKey(_ key: String?) -> Bool {
    guard let key, !key.isEmpty else { return false }
    return adeCloudMachineKeys.contains(key.lowercased())
  }

  private var adeCloudMachineKeys: Set<String> {
    var cloudKeys = Set(cloudServerInstances.compactMap { $0.machineKey?.lowercased() })
    for key in cloudAccountMachineKeys ?? [] { cloudKeys.insert(key.lowercased()) }
    return cloudKeys
  }
}

// MARK: - Launch gate

/// What the launch gate waits on now: the launch page's progress line.
enum CloudLaunchConnectPhase: Equatable {
  case reading
  case pairing
  case connecting
  case listing
}

/// The account project a launch's chat belongs to, for the page's Open.
struct CloudLaunchProjectRef: Equatable {
  let accountProjectId: String
  let name: String
}

/// How connecting a launch's new computer ended
/// (`SyncService.connectLaunchedCloudComputer`). Each one but `ready` is a
/// message and a button on the launch page.
enum CloudLaunchConnectOutcome: Equatable {
  /// The link reaches the computer and Work lists the chat (a lane launch:
  /// the link reaches it).
  case ready
  /// The account's computers could not be read, and the last list does not have it.
  case accountUnread
  /// The account's computers were read without it: it was deleted.
  case computerGone
  /// Another live computer shares its id, or the link reached another computer.
  case answersAsAnother
  case pairingFailed(String)
  /// No live link in time, or the computer rests.
  case notAnswering
  /// Live, and the chat did not list in time.
  case notListed
  /// Live, and the tabs show another project than the chat's.
  case otherProject(CloudLaunchProjectRef)
  /// The open was cancelled (the person left the page).
  case cancelled

  var traceName: String {
    switch self {
    case .ready: "ready"
    case .accountUnread: "account_unread"
    case .computerGone: "computer_gone"
    case .answersAsAnother: "answers_as_another"
    case .pairingFailed: "pairing_failed"
    case .notAnswering: "not_answering"
    case .notListed: "not_listed"
    case .otherProject: "other_project"
    case .cancelled: "cancelled"
    }
  }
}

/// One look at what the launch gate waits on.
struct CloudLaunchGateLook: Equatable {
  /// Another live account machine maps to the same fleet key.
  var sharesFleetKey = false
  /// The computer is the focused one: its own link carries it, with no pairing or pin.
  var focused = false
  /// A saved pairing for the fleet key.
  var paired = false
  var pairingFailure: String?
  /// In the kept-connected set.
  var pinned = false
  var live = false
  /// The live link's route is the launch's own computer.
  var reachesAccountKey = false
  /// Whether Work lists the chat in the tabs' project; nil for a lane launch
  /// (no chat to list). Read once the link reaches the computer.
  var chatListed: Bool?
  /// The computer's live roster has the chat (not only the account's saved
  /// rows that stand in before it arrives); the focused computer's open
  /// project has it.
  var chatInLiveRoster = false
  /// Whether the tabs show the chat's project; nil when the chat's project is not known.
  var tabsShowLaunchProject: Bool?
  var launchProject: CloudLaunchProjectRef?
}

enum CloudLaunchGateStep: Equatable {
  case pair
  case pin
  case waitForLink
  case waitForList
  case done(CloudLaunchConnectOutcome)
}

/// The launch gate's decision: what to do after one look. "Ready" needs a
/// saved pairing, a pin, a live link that reaches the launch's computer and
/// the chat listed in the tabs' project from the computer's live roster, in
/// that order; live never counts while the pairing failed, and the saved rows
/// that stand in for a cloud computer's roster never count as listed.
enum CloudLaunchGate {
  static func next(_ look: CloudLaunchGateLook, connectTimedOut: Bool, listTimedOut: Bool) -> CloudLaunchGateStep {
    if look.sharesFleetKey { return .done(.answersAsAnother) }
    if !look.focused {
      if let failure = look.pairingFailure { return .done(.pairingFailed(failure)) }
      if !look.paired { return connectTimedOut ? .done(.notAnswering) : .pair }
      if !look.pinned { return .pin }
    }
    if !look.live { return connectTimedOut ? .done(.notAnswering) : .waitForLink }
    if !look.reachesAccountKey { return .done(.answersAsAnother) }
    guard let listed = look.chatListed else { return .done(.ready) }
    if listed, look.chatInLiveRoster { return .done(.ready) }
    if look.tabsShowLaunchProject == false, let project = look.launchProject { return .done(.otherProject(project)) }
    return listTimedOut ? .done(.notListed) : .waitForList
  }
}
