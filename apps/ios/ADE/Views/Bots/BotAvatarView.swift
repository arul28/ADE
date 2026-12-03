import QuartzCore
import SwiftUI
import UIKit

// A scout's face: one of twelve animals on a soft colour disc. The iOS port of
// desktop `components/bots/avatar/` (BotAvatar.tsx, botSprites.ts,
// botAvatar.css) and of the look rules in `shared/types/bots.ts` and
// `shared/botRegistry.ts`.
//
// - 24 pt and under: the 48 px still. No animation, no timer, no observer.
// - Above: the 192 px still at rest. A clip plays one sprite sheet stepped
//   with `CALayer.contentsRect` on the render server (no main-thread work per
//   frame), the 96 or 160 sheet picked from the drawn pixel size, decoded off
//   the main thread before it shows, and it hands back to the still on frame 0
//   so nothing jumps.
// - Off screen, in the background, or with Reduce Motion: the still. The
//   sheet is dropped when its playback ends or the avatar leaves the screen.
// - One avatar plays at a time (`BotPlaybackCoordinator`): the newest wins; a
//   loop it interrupted plays again when it ends.
//
// The art is in `Assets.xcassets/Bots` as data sets (WebP):
// `bot-still48-<animal>`, `bot-still192-<animal>`,
// `bot-sheet96-<animal>-<clip>`, `bot-sheet160-<animal>-<clip>`.

// MARK: - Look

/// The twelve animals, in the order `defaultBotLookFor` indexes them.
enum BotAnimal: String, CaseIterable, Identifiable, Codable, Hashable {
  case lion, dog, monkey, bunny, cat, owl, fox, bear, frog, deer, koala, penguin
  var id: String { rawValue }
  var label: String { rawValue.capitalized }
}

/// The closed list of colours, in the order `defaultBotLookFor` indexes them
/// (desktop `BOT_COLORS`). Dark and light are Tailwind's 400 and 700 shades.
enum BotColorID: String, CaseIterable, Identifiable, Codable, Hashable {
  case indigo, sky, emerald, lime, amber, orange, rose, pink, violet, slate, teal, red
  var id: String { rawValue }

  var label: String {
    switch self {
    case .indigo: return "Periwinkle"
    case .sky: return "Glacier"
    case .emerald: return "Mint"
    case .lime: return "Pear"
    case .amber: return "Marigold"
    case .orange: return "Tangerine"
    case .rose: return "Watermelon"
    case .pink: return "Bubblegum"
    case .violet: return "Grape"
    case .slate: return "Graphite"
    case .teal: return "Lagoon"
    case .red: return "Cherry"
    }
  }

  private var hexes: (dark: UInt32, light: UInt32) {
    switch self {
    case .indigo: return (0x7c86ff, 0x4f39f6)
    case .sky: return (0x00bcff, 0x0069a8)
    case .emerald: return (0x00d492, 0x007a55)
    case .lime: return (0x9ae600, 0x497d00)
    case .amber: return (0xffb900, 0xbb4d00)
    case .orange: return (0xff8904, 0xca3500)
    case .rose: return (0xff637e, 0xec003f)
    case .pink: return (0xfb64b6, 0xe60076)
    case .violet: return (0xa684ff, 0x7f22fe)
    case .slate: return (0x90a1b9, 0x62748e)
    case .teal: return (0x00d5be, 0x00786f)
    case .red: return (0xff6467, 0xe7000b)
    }
  }

  /// The colour for the current appearance (the dark shade on dark, the light one on light).
  var color: Color {
    let (dark, light) = hexes
    return Color(UIColor { traits in
      let value = traits.userInterfaceStyle == .dark ? dark : light
      return UIColor(
        red: CGFloat((value >> 16) & 0xff) / 255,
        green: CGFloat((value >> 8) & 0xff) / 255,
        blue: CGFloat(value & 0xff) / 255,
        alpha: 1)
    })
  }
}

struct BotLook: Equatable, Hashable, Codable {
  var animal: BotAnimal
  var color: BotColorID

  /// A stored look, field by field: a value this build does not know (a newer
  /// build added it) becomes the seed's default for that field (desktop
  /// `normalizeBotLook`). Never nil.
  init(animal rawAnimal: String?, color rawColor: String?, seed: String) {
    let fallback = defaultBotLookFor(seed)
    animal = rawAnimal.flatMap(BotAnimal.init(rawValue:)) ?? fallback.animal
    color = rawColor.flatMap(BotColorID.init(rawValue:)) ?? fallback.color
  }

  init(animal: BotAnimal, color: BotColorID) {
    self.animal = animal
    self.color = color
  }
}

/// 32-bit FNV-1a over the seed's UTF-8 bytes, ASCII whitespace trimmed at both
/// ends and A-Z folded to a-z. Byte for byte the desktop's `lookHash`.
func botLookHash(_ seed: String) -> UInt32 {
  let space: Set<UInt8> = [0x20, 0x09, 0x0a, 0x0d]
  let bytes = Array(seed.utf8)
  var start = 0
  var end = bytes.count
  while start < end, space.contains(bytes[start]) { start += 1 }
  while end > start, space.contains(bytes[end - 1]) { end -= 1 }
  var hash: UInt32 = 0x811c9dc5
  for index in start..<end {
    let byte = bytes[index]
    let folded = byte >= 0x41 && byte <= 0x5a ? byte + 0x20 : byte
    hash = (hash ^ UInt32(folded)) &* 16_777_619
  }
  return hash
}

/// The look a scout gets from a seed (its name when it is made, or its id), the
/// same on every machine (desktop `defaultBotLookFor`). A twin in `taken`
/// steps the colour on to the first pair not taken.
func defaultBotLookFor(_ seed: String, taken: [BotLook] = []) -> BotLook {
  let animals = BotAnimal.allCases
  let colors = BotColorID.allCases
  let hash = botLookHash(seed)
  let animal = animals[Int(hash % UInt32(animals.count))]
  let colorIndex = Int((hash / UInt32(animals.count)) % UInt32(colors.count))
  let takenColors = Set(taken.filter { $0.animal == animal }.map(\.color))
  for step in 0..<colors.count {
    let color = colors[(colorIndex + step) % colors.count]
    if !takenColors.contains(color) { return BotLook(animal: animal, color: color) }
  }
  return BotLook(animal: animal, color: colors[colorIndex])
}

/// What the avatar plays (desktop `BotAvatarState`). Idle and thinking loop;
/// signature, done and failed play once and return to the still.
enum BotAvatarState: String, CaseIterable, Identifiable {
  case still, idle, signature, thinking, done, failed
  var id: String { rawValue }
  var isLoop: Bool { self == .idle || self == .thinking }
  var isOneShot: Bool { self == .signature || self == .done || self == .failed }
  /// The sheet's file name for this clip.
  fileprivate var sheetFile: String? {
    switch self {
    case .still: return nil
    case .signature: return "sig"
    default: return rawValue
    }
  }
}

// MARK: - Art

enum BotArt {
  /// At and under this size the avatar is the small still and never animates.
  static let stillMaxSize: CGFloat = 24

  struct Tier: Equatable {
    let pixels: Int
    let cols: Int
    let rows: Int
    let frames: Int
    let fps: Double
    var duration: CFTimeInterval { Double(frames) / fps }
  }

  /// The manifest's two sheet sizes: 96 (8x4, 32 frames, 16 fps) and 160 (6x6, 36 frames, 18 fps).
  static let tier96 = Tier(pixels: 96, cols: 8, rows: 4, frames: 32, fps: 16)
  static let tier160 = Tier(pixels: 160, cols: 6, rows: 6, frames: 36, fps: 18)

  /// The smaller sheet when it is sharp enough for the drawn pixels.
  static func tier(points: CGFloat, scale: CGFloat) -> Tier {
    points * scale <= 96 ? tier96 : tier160
  }

  // Stills are small (9 KB and 147 KB decoded) and shown everywhere: kept.
  private static let stills = NSCache<NSString, UIImage>()

  static func still(_ animal: BotAnimal, small: Bool) -> UIImage? {
    let name = "bot-still\(small ? 48 : 192)-\(animal.rawValue)"
    if let held = stills.object(forKey: name as NSString) { return held }
    guard let data = NSDataAsset(name: name)?.data, let image = UIImage(data: data) else { return nil }
    let ready = image.preparingForDisplay() ?? image
    stills.setObject(ready, forKey: name as NSString)
    return ready
  }

  /// One sheet, read and decoded off the main thread. Never cached: a sheet
  /// is 1.2 or 3.7 MB decoded and is dropped as soon as its playback ends.
  static func sheet(_ animal: BotAnimal, clip: BotAvatarState, tier: Tier) async -> CGImage? {
    guard let file = clip.sheetFile else { return nil }
    let name = "bot-sheet\(tier.pixels)-\(animal.rawValue)-\(file)"
    return await Task.detached(priority: .userInitiated) { () -> CGImage? in
      guard let data = NSDataAsset(name: name)?.data, let image = UIImage(data: data) else { return nil }
      return (image.preparingForDisplay() ?? image).cgImage
    }.value
  }
}

// MARK: - One playback at a time

/// Who may play right now. A new claim yields the current one: a one-shot it
/// interrupts is dropped, a loop waits and plays again when the newer claims
/// end. The same rule as desktop `claimBotPlayback`.
@MainActor
final class BotPlaybackCoordinator {
  static let shared = BotPlaybackCoordinator()

  private struct Lease {
    let id: UUID
    let loop: Bool
    let onYield: () -> Void
    let onResume: () -> Void
  }

  private var stack: [Lease] = []

  func claim(loop: Bool, onYield: @escaping () -> Void, onResume: @escaping () -> Void) -> UUID {
    if let top = stack.last {
      if !top.loop { stack.removeLast() }
      top.onYield()
    }
    let lease = Lease(id: UUID(), loop: loop, onYield: onYield, onResume: onResume)
    stack.append(lease)
    return lease.id
  }

  func release(_ id: UUID) {
    guard let index = stack.firstIndex(where: { $0.id == id }) else { return }
    let wasTop = index == stack.count - 1
    stack.remove(at: index)
    if wasTop, let next = stack.last { next.onResume() }
  }
}

// MARK: - View

struct BotAvatarView: View {
  let look: BotLook
  var size: CGFloat
  /// The clip to show. A one-shot plays once each time it is set or `playKey` changes.
  var state: BotAvatarState = .still
  /// Change it to play the current one-shot again.
  var playKey: Int = 0
  /// A machine home that cannot be reached: a dimmed still. Never pass true
  /// for a scout on DAEX Cloud, which has no asleep or offline look.
  var offline: Bool = false
  /// Scales in, then plays the signature move once (a new scout).
  var birth: Bool = false
  var showsDisc: Bool = true
  /// VoiceOver label. Without it the avatar is decoration.
  var label: String? = nil

  var body: some View {
    Group {
      if size <= BotArt.stillMaxSize {
        BotAvatarStill(look: look, size: size, offline: offline, showsDisc: showsDisc)
      } else {
        BotAvatarLive(look: look, size: size, state: state, playKey: playKey, offline: offline, birth: birth, showsDisc: showsDisc)
      }
    }
    .frame(width: size, height: size)
    .accessibilityElement()
    .accessibilityHidden(label == nil)
    .accessibilityLabel(label ?? "")
  }
}

/// The soft colour disc behind the head (desktop `.bot-av-disc`).
private struct BotAvatarDisc: View {
  let color: BotColorID
  let small: Bool
  @Environment(\.colorScheme) private var colorScheme

  var body: some View {
    let dark = colorScheme == .dark
    let tint = color.color
    GeometryReader { proxy in
      let side = proxy.size.width
      if small {
        Circle()
          .fill(tint.opacity(dark ? 0.30 : 0.24))
          .overlay(Circle().strokeBorder(tint.opacity(0.55), lineWidth: 1))
          .padding(side * 0.04)
      } else {
        // inset 9% top, 8% sides, 7% bottom: a little wider than the head and a little low.
        Ellipse()
          .fill(RadialGradient(
            colors: [tint.opacity(dark ? 0.30 : 0.24), tint.opacity(dark ? 0.11 : 0.08)],
            center: UnitPoint(x: 0.5, y: 0.42),
            startRadius: 0,
            endRadius: side * 0.84 * 0.55)) // CSS: 72% of the farthest corner
          .overlay(Ellipse().strokeBorder(tint.opacity(dark ? 0.34 : 0.40), lineWidth: 1))
          .frame(width: side * 0.84, height: side * 0.84)
          .position(x: side / 2, y: side * (0.09 + 0.42))
      }
    }
  }
}

private struct BotAvatarStill: View {
  let look: BotLook
  let size: CGFloat
  let offline: Bool
  let showsDisc: Bool

  var body: some View {
    ZStack {
      if showsDisc {
        BotAvatarDisc(color: look.color, small: true).opacity(offline ? 0.45 : 1)
      }
      if let image = BotArt.still(look.animal, small: true) {
        Image(uiImage: image)
          .resizable()
          .interpolation(.high)
          .opacity(offline ? 0.5 : 1)
          .saturation(offline ? 0.35 : 1)
      }
    }
  }
}

private struct BotAvatarLive: View {
  let look: BotLook
  let size: CGFloat
  let state: BotAvatarState
  let playKey: Int
  let offline: Bool
  let birth: Bool
  let showsDisc: Bool

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.scenePhase) private var scenePhase
  @Environment(\.displayScale) private var displayScale
  @State private var onScreen = false
  @State private var born = true
  @State private var birthKey = 0

  var body: some View {
    ZStack {
      if showsDisc {
        BotAvatarDisc(color: look.color, small: false).opacity(offline ? 0.45 : 1)
      }
      BotSheetPlayer(
        look: look,
        tier: BotArt.tier(points: size, scale: displayScale),
        state: state,
        playKey: playKey,
        birthKey: birthKey,
        offline: offline,
        canPlay: onScreen && scenePhase == .active && !reduceMotion)
        .opacity(offline ? 0.5 : 1)
        .saturation(offline ? 0.35 : 1)
    }
    .scaleEffect(born ? 1 : 0.35)
    .opacity(born ? 1 : 0)
    .onAppear {
      onScreen = true
      guard birth, !reduceMotion else { return }
      born = false
      withAnimation(.spring(response: 0.46, dampingFraction: 0.62)) { born = true }
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.46) { birthKey += 1 }
    }
    .onDisappear { onScreen = false }
  }
}

/// The still and the sheet in one UIKit view, so a clip steps on the render
/// server: a discrete `contentsRect` keyframe animation, one value per frame.
private struct BotSheetPlayer: UIViewRepresentable {
  let look: BotLook
  let tier: BotArt.Tier
  let state: BotAvatarState
  let playKey: Int
  /// Bumped once a birth's scale-in ends: plays the signature move once.
  let birthKey: Int
  let offline: Bool
  let canPlay: Bool

  func makeUIView(context: Context) -> BotSheetPlayerView { BotSheetPlayerView() }

  func updateUIView(_ view: BotSheetPlayerView, context: Context) {
    view.update(
      look: look,
      tier: tier,
      state: state,
      playKey: playKey,
      birthKey: birthKey,
      offline: offline,
      canPlay: canPlay)
  }

  static func dismantleUIView(_ view: BotSheetPlayerView, coordinator: ()) {
    view.tearDown()
  }
}

@MainActor
final class BotSheetPlayerView: UIView, CAAnimationDelegate {
  private let stillLayer = CALayer()
  private let sheetLayer = CALayer()

  private var look: BotLook?
  private var tier = BotArt.tier160
  private var state: BotAvatarState = .still
  private var lastPlayKey: Int?
  private var lastBirthKey = 0
  private var canPlay = false
  private var offline = false

  /// A one-shot asked for and not played to its end yet.
  private var oneShot: (clip: BotAvatarState, id: Int)?
  private var oneShotSerial = 0

  private struct Active {
    let clip: BotAvatarState
    let oneShotID: Int?
    let tier: BotArt.Tier
    var running = false
    var beganAt: CFTimeInterval = 0
  }

  private var active: Active?
  private var lease: UUID?
  private var leaseIsLoop = false
  private var yielded = false
  private var loadGeneration = 0
  private var handOver: DispatchWorkItem?
  private var sheetMissing = false

  override init(frame: CGRect) {
    super.init(frame: frame)
    isUserInteractionEnabled = false
    for layer in [stillLayer, sheetLayer] {
      layer.contentsGravity = .resizeAspect
      layer.magnificationFilter = .linear
      layer.minificationFilter = .trilinear
      self.layer.addSublayer(layer)
    }
    sheetLayer.isHidden = true
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

  override func layoutSubviews() {
    super.layoutSubviews()
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    stillLayer.frame = bounds
    sheetLayer.frame = bounds
    stillLayer.contentsScale = window?.screen.scale ?? 2
    sheetLayer.contentsScale = stillLayer.contentsScale
    CATransaction.commit()
  }

  func update(look: BotLook, tier: BotArt.Tier, state: BotAvatarState, playKey: Int, birthKey: Int, offline: Bool, canPlay: Bool) {
    if self.look != look {
      self.look = look
      sheetMissing = false
      CATransaction.begin()
      CATransaction.setDisableActions(true)
      stillLayer.contents = BotArt.still(look.animal, small: false)?.cgImage
      CATransaction.commit()
      stopNow()
    }
    self.tier = tier
    self.offline = offline
    self.canPlay = canPlay

    // A one-shot plays when the state turns to one, or when the key changes.
    let keyChanged = lastPlayKey != nil && lastPlayKey != playKey
    if canPlay, state.isOneShot, state != self.state || keyChanged {
      oneShotSerial += 1
      oneShot = (state, oneShotSerial)
    } else if canPlay, birthKey != lastBirthKey {
      oneShotSerial += 1
      oneShot = (.signature, oneShotSerial)
    }
    lastBirthKey = birthKey
    if !canPlay { oneShot = nil }
    lastPlayKey = playKey
    self.state = state
    reconcile()
  }

  /// The clip that should be on screen now, or nil for the still.
  private var desired: (clip: BotAvatarState, oneShotID: Int?)? {
    guard canPlay, !offline, !sheetMissing else { return nil }
    if let oneShot { return (oneShot.clip, oneShot.id) }
    return state.isLoop ? (state, nil) : nil
  }

  private func reconcile() {
    if yielded {
      // A newer avatar plays. Keep this loop's place while the loop is still
      // wanted; anything else (a one-shot asked for, off screen) gives it up.
      if canPlay, !offline, state.isLoop, oneShot == nil { return }
      yielded = false
      releaseLease()
    }
    let want = desired
    if let current = active {
      if let want, want.clip == current.clip, want.oneShotID == current.oneShotID, current.tier == tier { return }
      if !canPlay || offline || !current.running { stopNow(); start(want); return }
      if current.oneShotID != nil { return } // a running one-shot plays to its end
      scheduleLoopEnd()                      // a running loop finishes its cycle on frame 0
      return
    }
    start(want)
  }

  private func start(_ want: (clip: BotAvatarState, oneShotID: Int?)?) {
    guard let want, let look else { releaseLease(); return }
    if lease == nil || leaseIsLoop != (want.oneShotID == nil) {
      releaseLease()
      leaseIsLoop = want.oneShotID == nil
      lease = BotPlaybackCoordinator.shared.claim(
        loop: leaseIsLoop,
        onYield: { [weak self] in self?.yieldToNewer() },
        onResume: { [weak self] in self?.resumeAfterNewer() })
    }
    active = Active(clip: want.clip, oneShotID: want.oneShotID, tier: tier)
    loadGeneration += 1
    let generation = loadGeneration
    let tier = self.tier
    Task { @MainActor [weak self] in
      let image = await BotArt.sheet(look.animal, clip: want.clip, tier: tier)
      guard let self, generation == self.loadGeneration, var current = self.active else { return }
      guard let image else {
        // A sheet that will not load stays away until the look changes: the still shows.
        self.sheetMissing = true
        self.oneShot = nil
        self.stopNow()
        self.releaseLease()
        return
      }
      current.running = true
      current.beganAt = CACurrentMediaTime()
      self.active = current
      self.play(image, tier: tier, loop: want.oneShotID == nil)
    }
  }

  private func play(_ image: CGImage, tier: BotArt.Tier, loop: Bool) {
    var rects: [NSValue] = []
    var times: [NSNumber] = []
    let width = 1 / CGFloat(tier.cols)
    let height = 1 / CGFloat(tier.rows)
    for frame in 0..<tier.frames {
      let rect = CGRect(x: CGFloat(frame % tier.cols) * width, y: CGFloat(frame / tier.cols) * height, width: width, height: height)
      rects.append(NSValue(cgRect: rect))
      times.append(NSNumber(value: Double(frame) / Double(tier.frames)))
    }
    times.append(1) // discrete: one more key time than values
    let animation = CAKeyframeAnimation(keyPath: "contentsRect")
    animation.values = rects
    animation.keyTimes = times
    animation.calculationMode = .discrete
    animation.duration = tier.duration
    animation.repeatCount = loop ? .infinity : 1
    animation.isRemovedOnCompletion = false
    animation.fillMode = .forwards
    animation.delegate = self
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    sheetLayer.contents = image
    sheetLayer.contentsRect = rects[0].cgRectValue // frame 0 is the still: no flash
    sheetLayer.add(animation, forKey: "frames")
    sheetLayer.isHidden = false
    stillLayer.isHidden = true
    CATransaction.commit()
  }

  nonisolated func animationDidStop(_ anim: CAAnimation, finished flag: Bool) {
    guard flag else { return }
    MainActor.assumeIsolated { self.finished() }
  }

  /// A one-shot played to its end, or a loop reached frame 0 after it was let go.
  private func finished() {
    let endedOneShot = active?.oneShotID
    stopNow()
    if let endedOneShot, oneShot?.id == endedOneShot { oneShot = nil }
    start(desired)
  }

  private func scheduleLoopEnd() {
    guard handOver == nil, let current = active else { return }
    let elapsed = CACurrentMediaTime() - current.beganAt
    let into = elapsed.truncatingRemainder(dividingBy: current.tier.duration)
    let remaining = into < 0.001 ? 0 : current.tier.duration - into
    let work = DispatchWorkItem { [weak self] in
      guard let self else { return }
      self.handOver = nil
      self.finished()
    }
    handOver = work
    DispatchQueue.main.asyncAfter(deadline: .now() + remaining, execute: work)
  }

  /// Back to the still and the sheet dropped.
  private func stopNow() {
    handOver?.cancel()
    handOver = nil
    loadGeneration += 1
    active = nil
    CATransaction.begin()
    CATransaction.setDisableActions(true)
    sheetLayer.removeAllAnimations()
    sheetLayer.contents = nil
    sheetLayer.isHidden = true
    stillLayer.isHidden = false
    CATransaction.commit()
  }

  /// A newer claim took over. A loop keeps its place and waits; a one-shot is
  /// dropped (the coordinator popped it), and the avatar asks again on the
  /// next turn for whatever it still wants, as desktop does on its next render.
  private func yieldToNewer() {
    stopNow()
    if leaseIsLoop {
      yielded = true
      return
    }
    lease = nil
    oneShot = nil
    DispatchQueue.main.async { [weak self] in self?.reconcile() }
  }

  private func resumeAfterNewer() {
    yielded = false
    reconcile()
  }

  private func releaseLease() {
    if let lease { BotPlaybackCoordinator.shared.release(lease) }
    lease = nil
  }

  func tearDown() {
    stopNow()
    releaseLease()
  }
}

#if DEBUG
/// `-adePreviewScreen bot-avatar`: the twelve animals at one size
/// (`-botAvatarSize 24 | 40 | 120`), or one avatar with a button per clip
/// (`-botAvatarPlay <animal>`). Fixtures only; compiled out of release.
struct BotAvatarPreviewScreen: View {
  private let size = CGFloat(UserDefaults.standard.integer(forKey: "botAvatarSize"))
  private let playAnimal = UserDefaults.standard.string(forKey: "botAvatarPlay").flatMap(BotAnimal.init(rawValue:))

  var body: some View {
    if let playAnimal {
      BotAvatarPlayPreview(look: defaultBotLookFor(playAnimal.rawValue).with(animal: playAnimal))
    } else {
      grid(size: size > 0 ? size : 40)
    }
  }

  private func grid(size: CGFloat) -> some View {
    let columns = size > 60 ? 3 : 4
    return ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        Text("\(Int(size)) pt").font(.headline)
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: columns), spacing: size > 60 ? 18 : 14) {
          ForEach(Array(BotAnimal.allCases.enumerated()), id: \.element) { index, animal in
            VStack(spacing: 6) {
              BotAvatarView(look: BotLook(animal: animal, color: BotColorID.allCases[index]), size: size, label: animal.label)
              Text(animal.label).font(.caption).foregroundStyle(.secondary)
            }
          }
        }
      }
      .padding(20)
    }
  }
}

private struct BotAvatarPlayPreview: View {
  let look: BotLook
  @State private var state: BotAvatarState = .still
  @State private var key = 0
  @State private var offline = false

  var body: some View {
    VStack(spacing: 28) {
      Spacer()
      BotAvatarView(look: look, size: 180, state: state, playKey: key, offline: offline, label: look.animal.label)
      Text(offline ? "Offline" : state.rawValue.capitalized).font(.headline)
      LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 4), spacing: 10) {
        ForEach(BotAvatarState.allCases) { clip in
          Button(clip.rawValue.capitalized) {
            offline = false
            state = clip
            key += 1
          }
          .buttonStyle(.bordered)
        }
        Button("Offline") { offline = true; state = .still }.buttonStyle(.bordered)
      }
      .padding(.horizontal)
      Spacer()
    }
  }
}

private extension BotLook {
  func with(animal: BotAnimal) -> BotLook { BotLook(animal: animal, color: color) }
}
#endif
