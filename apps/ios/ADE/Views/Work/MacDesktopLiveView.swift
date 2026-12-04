import AVFoundation
import SwiftUI
import UIKit

/// One lane's live-view subscription and its decoder.
///
/// Owns the display layer relationship through an `H264SampleBufferFeeder`,
/// which holds the frame gate and the format description. It deliberately
/// does not own the socket: records arrive through
/// `SyncService.registerMacDesktopStream`, and lifecycle (visible, foreground,
/// connected) is the sheet's business.
@MainActor
final class MacDesktopLiveSession: ObservableObject {
  enum Phase: Equatable {
    case idle
    case connecting
    case waitingForKeyframe
    case live
    case ended(reason: String, message: String?)
    case failed(String)
  }

  let laneId: String
  /// Stable per lane and per app instance, so a rebuilt view cannot stack a
  /// second subscription onto the host for the same lane.
  let subscriptionId: String
  let viewerLabel: String?

  /// A scout's own screen instead of a lane's: the stream goes through its
  /// home's `bots.screen*` commands on `machineKey`'s socket. The same pushes
  /// and the same player.
  struct BotScreen: Equatable {
    let botId: String
    let machineKey: String
    let width: Int
    let height: Int
  }

  let botScreen: BotScreen?
  /// The computer whose screen this is, for the waiting lines ("the Mac", "the PC").
  let hostName: String

  /// The label the host records for this viewer. Deliberately generic: the
  /// device's own name ("Arul's iPhone") is user-identifying, and the host
  /// only uses this to say who is watching.
  static func defaultViewerLabel() -> String {
    UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
  }

  @Published private(set) var phase: Phase = .idle
  @Published private(set) var hasFrame = false
  @Published private(set) var pictureWidth: Int?
  @Published private(set) var pictureHeight: Int?

  private let feeder = H264SampleBufferFeeder()
  private var isStarting = false
  /// Bumped by every stop so a subscribe still in flight cannot land its reply
  /// on a session that was torn down while it waited.
  private var generation = 0
  private weak var service: SyncService?
  private var retryPolicy = AppleStreamRetryPolicy()
  private var firstFrameTask: Task<Void, Never>?
  /// The host still has a subscription that drew nothing.
  private var firstFrameMissed = false
  /// The host sends a keyframe every two seconds once its encoder runs.
  private static let firstFrameTimeout: TimeInterval = 10

  init(laneId: String, subscriptionId: String, viewerLabel: String?, hostName: String, botScreen: BotScreen? = nil) {
    self.laneId = laneId
    self.subscriptionId = subscriptionId
    self.viewerLabel = viewerLabel
    self.hostName = hostName
    self.botScreen = botScreen
    if let botScreen, botScreen.width > 0, botScreen.height > 0 {
      pictureWidth = botScreen.width
      pictureHeight = botScreen.height
    }
  }

  /// The picture's shape for the card's aspect ratio. The config record and the
  /// subscribe reply both carry it; 16:9 is the host's own default until one
  /// lands.
  var aspectRatio: CGFloat {
    guard
      let width = pictureWidth,
      let height = pictureHeight,
      width > 0,
      height > 0
    else { return 16.0 / 9.0 }
    return CGFloat(width) / CGFloat(height)
  }

  // MARK: - Lifecycle

  /// The person asked, so the automatic tries start over.
  func reconnect(using service: SyncService) async {
    retryPolicy.reset()
    await start(using: service)
  }

  /// Confirms the lane has a display, then asks the host to start pushing.
  func start(using service: SyncService) async {
    guard !isStarting else { return }
    self.service = service
    isStarting = true
    defer { isStarting = false }
    generation += 1
    let token = generation
    phase = .connecting
    if firstFrameMissed {
      // The host answers a repeated id with the live subscription, so that one ends first.
      firstFrameMissed = false
      if let botScreen {
        await service.botScreenUnsubscribe(machineKey: botScreen.machineKey, subscriptionId: subscriptionId)
      } else {
        try? await service.macDesktopStreamUnsubscribe(laneId: laneId, subscriptionId: subscriptionId)
      }
      guard token == generation else { return }
      // A late frame of the old subscription may have said live.
      phase = .connecting
    }
    if let botScreen {
      // The home refuses a scout with no screen open: watching never starts one.
      do {
        let reply = try await service.botScreenSubscribe(
          botId: botScreen.botId,
          machineKey: botScreen.machineKey,
          subscriptionId: subscriptionId,
          viewerLabel: viewerLabel
        )
        guard token == generation else { return }
        if let width = reply.width, let height = reply.height, width > 0, height > 0 {
          pictureWidth = width
          pictureHeight = height
        }
        subscribed()
      } catch {
        guard token == generation else { return }
        retryOrFail(error.localizedDescription)
      }
      return
    }
    do {
      let status = try await service.macDesktopGetStatus(laneId: laneId)
      guard token == generation else { return }
      guard status.supported else {
        phase = .failed("This machine can't host a lane screen.")
        return
      }
      guard let display = status.display else {
        phase = .failed("The lane's screen is off.")
        return
      }
      pictureWidth = display.width
      pictureHeight = display.height
      let reply = try await service.macDesktopStreamSubscribe(
        laneId: laneId,
        subscriptionId: subscriptionId,
        viewerLabel: viewerLabel
      )
      guard token == generation else { return }
      if let width = reply.width, let height = reply.height, width > 0, height > 0 {
        pictureWidth = width
        pictureHeight = height
      }
      subscribed()
    } catch {
      guard token == generation else { return }
      if (error as NSError).userInfo["ADEErrorCode"] as? String == "unsupported_action" {
        phase = .failed(Self.message(for: error))
      } else {
        retryOrFail(Self.message(for: error))
      }
    }
  }

  private func subscribed() {
    retryPolicy.streamOpened(at: Date())
    // Its first frame can land before the reply.
    if phase == .connecting { awaitFirstFrame() }
  }

  private func awaitFirstFrame() {
    phase = .waitingForKeyframe
    firstFrameTask?.cancel()
    firstFrameTask = Task { [weak self] in
      try? await Task.sleep(for: .seconds(Self.firstFrameTimeout))
      guard !Task.isCancelled, let self, self.phase == .waitingForKeyframe else { return }
      self.firstFrameMissed = true
      self.retryOrFail("The picture didn't start.")
    }
  }

  /// Subscribes again by itself a few times, then shows why it can't. Every call needs the
  /// machine's live connection, so a retry never wakes a sleeping computer.
  private func retryOrFail(_ message: String) {
    guard let delay = retryPolicy.nextDelay(transient: true, started: true, visible: true) else {
      phase = .failed(message)
      return
    }
    phase = .connecting
    let token = generation
    Task { [weak self] in
      try? await Task.sleep(for: .seconds(delay))
      // A late first frame may have started the picture meanwhile.
      guard let self, token == self.generation, self.phase == .connecting, let service = self.service else { return }
      await self.start(using: service)
    }
  }

  /// Drops the subscription and the decoder's state. Safe to call twice, and
  /// safe to call when the start never completed.
  func stop(using service: SyncService) {
    generation += 1
    isStarting = false
    firstFrameTask?.cancel()
    retryPolicy.reset()
    service.unregisterMacDesktopStream(subscriptionId: subscriptionId)
    if let botScreen {
      let id = subscriptionId
      Task { await service.botScreenUnsubscribe(machineKey: botScreen.machineKey, subscriptionId: id) }
    } else if service.isLaneMachineConnected(laneId: laneId), service.supportsMacDesktopStream(laneId: laneId) {
      let id = subscriptionId
      let lane = laneId
      Task { try? await service.macDesktopStreamUnsubscribe(laneId: lane, subscriptionId: id) }
    }
    phase = .idle
    hasFrame = false
    feeder.reset()
  }

  // MARK: - Decoder

  func attach(_ layer: AVSampleBufferDisplayLayer) {
    layer.videoGravity = .resizeAspect
    layer.backgroundColor = UIColor.clear.cgColor
    feeder.attach(layer)
  }

  func detach(_ layer: AVSampleBufferDisplayLayer) {
    feeder.detach(layer)
  }

  func consume(_ record: MacDesktopStreamRecord) {
    guard record.subscriptionId == subscriptionId else { return }
    switch record.kind {
    case .config:
      noteConfig(record.data)
    case .frame:
      noteFrame(record)
    }
  }

  func noteEnded(_ ended: MacDesktopStreamEnded) {
    guard ended.subscriptionId == subscriptionId else { return }
    switch ended.reason {
    case "unsubscribed":
      if !isStarting { phase = .idle }
    case "connection_closed":
      // The socket is gone; the sheet's reconnect path re-subscribes. Keep the
      // last frame on screen rather than flashing the placeholder.
      phase = .connecting
    case "stopped", "display_destroyed":
      phase = .ended(reason: ended.reason, message: ended.message)
    default:
      retryOrFail(ended.message ?? "The desktop stream stopped.")
    }
  }

  private func noteConfig(_ data: Data) {
    guard let config = try? JSONDecoder().decode(MacDesktopStreamConfig.self, from: data) else {
      return
    }
    if config.width > 0, config.height > 0 {
      pictureWidth = config.width
      pictureHeight = config.height
    }
    if !hasFrame, phase != .waitingForKeyframe {
      awaitFirstFrame()
    }
  }

  private func noteFrame(_ record: MacDesktopStreamRecord) {
    switch feeder.feed(annexB: record.data, keyframe: record.keyframe, seq: record.seq) {
    case .enqueued:
      retryPolicy.frameDecoded(at: Date())
      if !hasFrame {
        hasFrame = true
      }
      if phase != .live {
        phase = .live
        firstFrameMissed = false
      }
    case .recovering:
      // The decoder lost its references and its picture is gone. The host
      // sends a keyframe every two seconds; the placeholder says so until then.
      hasFrame = false
    case .held:
      break
    }
  }

  private static func message(for error: Error) -> String {
    let nsError = error as NSError
    if (nsError.userInfo["ADEErrorCode"] as? String) == "unsupported_action" {
      return "Live video isn't available from this machine."
    }
    return macDesktopVisibleMessage(for: error)
  }
}

/// The `UIView` whose backing layer is the display layer.
final class MacDesktopDisplayLayerView: UIView {
  override class var layerClass: AnyClass { AVSampleBufferDisplayLayer.self }

  var displayLayer: AVSampleBufferDisplayLayer {
    // `layerClass` guarantees this cast.
    guard let layer = layer as? AVSampleBufferDisplayLayer else {
      fatalError("MacDesktopDisplayLayerView's backing layer must be AVSampleBufferDisplayLayer")
    }
    return layer
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .clear
    isOpaque = false
    displayLayer.videoGravity = .resizeAspect
    displayLayer.backgroundColor = UIColor.clear.cgColor
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }
}

/// Bridges the display layer into SwiftUI, with the session as the coordinator
/// so dismantling detaches the layer even when the card is rebuilt.
struct MacDesktopLiveView: UIViewRepresentable {
  @ObservedObject var session: MacDesktopLiveSession

  final class Coordinator {
    let session: MacDesktopLiveSession

    init(session: MacDesktopLiveSession) {
      self.session = session
    }
  }

  func makeCoordinator() -> Coordinator {
    Coordinator(session: session)
  }

  func makeUIView(context: Context) -> MacDesktopDisplayLayerView {
    let view = MacDesktopDisplayLayerView()
    session.attach(view.displayLayer)
    return view
  }

  func updateUIView(_ uiView: MacDesktopDisplayLayerView, context: Context) {
    session.attach(uiView.displayLayer)
  }

  static func dismantleUIView(_ uiView: MacDesktopDisplayLayerView, coordinator: Coordinator) {
    coordinator.session.detach(uiView.displayLayer)
  }
}

/// The card's picture slot: the live layer, with the last still (or a small
/// status line) behind it until the first keyframe decodes.
struct MacDesktopLivePicture: View {
  @ObservedObject var session: MacDesktopLiveSession
  var placeholder: UIImage?
  /// False when the host view draws its own status over the picture (the
  /// full-screen viewer), so the same sentence is not shown twice.
  var showsWaitingStatus: Bool = true
  var cornerRadius: CGFloat = 12

  var body: some View {
    ZStack {
      MacDesktopLiveView(session: session)
        .adeReplayMasked()
      if !session.hasFrame {
        if let placeholder {
          Image(uiImage: placeholder)
            .resizable()
            .scaledToFit()
        } else if showsWaitingStatus {
          waitingSurface
        }
      }
    }
    .frame(maxWidth: .infinity)
    .aspectRatio(session.aspectRatio, contentMode: .fit)
    .liveStageReportsAspect(session.aspectRatio)
    .background(
      Color.black.opacity(0.12),
      in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
    )
    .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
    .accessibilityElement(children: .combine)
    .accessibilityLabel("This lane's screen")
  }

  @ViewBuilder
  private var waitingSurface: some View {
    VStack(spacing: 6) {
      switch session.phase {
      case .connecting:
        ProgressView()
        Text("Connecting to \(session.hostName)…")
      case .waitingForKeyframe:
        ProgressView()
        Text("Starting the picture…")
      case .ended:
        Image(systemName: "pause.circle")
          .foregroundStyle(ADEColor.textMuted)
        Text("The stream stopped.")
      case .failed(let message):
        Image(systemName: "exclamationmark.triangle")
          .foregroundStyle(ADEColor.warning)
        Text(message)
      case .idle, .live:
        Color.clear
      }
    }
    .font(.caption)
    .foregroundStyle(ADEColor.textSecondary)
    .multilineTextAlignment(.center)
    .padding(8)
  }
}

// MARK: - Takeover

/// The letterboxed picture inside the view, in the view's own pixels.
struct MacDesktopViewRect: Equatable {
  var width: Double
  var height: Double
}

/// The lane display, in host points, plus where it sits on the global plane.
struct MacDesktopDisplayGeometry: Equatable {
  var width: Double
  var height: Double
  var originX: Double
  var originY: Double
}

enum MacDesktopControlEvent: Equatable {
  case move(MacDesktopPoint)
  case click(MacDesktopPoint)
  case drag(from: MacDesktopPoint, to: MacDesktopPoint)
  case release(button: String?)
}

enum MacDesktopControlGesture {
  /// A press and release farther apart than this, in host points, is a drag.
  static let dragSlop: Double = 4

  static func ended(from: MacDesktopPoint?, to: MacDesktopPoint) -> MacDesktopControlEvent {
    if let from, abs(from.x - to.x) > dragSlop || abs(from.y - to.y) > dragSlop {
      return .drag(from: from, to: to)
    }
    return .click(to)
  }
}

enum MacDesktopControlWire {
  static func call(laneId: String, controllerId: String, event: MacDesktopControlEvent) -> [String: Any] {
    var args: [String: Any] = [
      "laneId": laneId,
      "controllerId": controllerId,
      "mode": "real",
      "silent": true,
    ]
    let kind: String
    switch event {
    case .move(let point):
      kind = "move"
      args["x"] = point.x
      args["y"] = point.y
    case .click(let point):
      kind = "click"
      args["x"] = point.x
      args["y"] = point.y
      args["button"] = "left"
      args["count"] = 1
    case .drag(let from, let to):
      kind = "drag"
      args["from"] = ["x": from.x, "y": from.y]
      args["to"] = ["x": to.x, "y": to.y]
    case .release(let button):
      kind = "releaseInput"
      if let button { args["button"] = button }
    }
    return ["kind": kind, "args": args]
  }
}

/// One in-flight move at a time, always the latest point.
///
/// A finger produces a point per frame. Sending each one and waiting would
/// queue a trail of stale positions behind the finger; dropping the ones that
/// arrive while a send is out is what a pointer actually is.
@MainActor
final class MacDesktopPointerPump {
  private var busy = false
  private var latest: MacDesktopPoint?

  func push(_ point: MacDesktopPoint, send: @escaping (MacDesktopPoint) async -> Void) {
    latest = point
    guard !busy else { return }
    busy = true
    Task { await self.drain(send: send) }
  }

  private func drain(send: @escaping (MacDesktopPoint) async -> Void) async {
    while !Task.isCancelled {
      guard let point = latest else { break }
      latest = nil
      await send(point)
    }
    busy = false
    if latest != nil, !Task.isCancelled {
      busy = true
      await drain(send: send)
    }
  }
}

/// The lease on the lane's screen this phone holds, if any.
///
/// Owned by whoever offers Take control: the tools sheet's picture keeps its
/// own, the full-screen viewer hands one in so its menu can take and return
/// control while the picture carries the finger. Every call names the lane,
/// so it goes to the machine that owns it.
@MainActor
final class MacDesktopControlHolder: ObservableObject {
  /// This phone's controller id for the lease, stable for the picture's life.
  let token = UUID().uuidString
  @Published private(set) var holderId: String?
  @Published private(set) var busy = false
  @Published var errorText: String?
  @Published var notice: String?
  /// A press went down on the Mac and has not come up yet.
  var pressOutstanding = false
  var dragStart: MacDesktopPoint?

  var controlling: Bool { holderId != nil }

  func take(laneId: String, using service: SyncService) async {
    guard !busy, holderId == nil else { return }
    busy = true
    errorText = nil
    notice = nil
    defer { busy = false }
    do {
      let lease = try await service.macDesktopTakeControl(
        laneId: laneId,
        controllerId: token,
        controllerLabel: MacDesktopLiveSession.defaultViewerLabel()
      )
      holderId = lease.holderId
    } catch {
      errorText = (error as NSError).localizedDescription
    }
  }

  /// Renews every 20 s while held. A refused renew means the lease is gone.
  func heartbeat(laneId: String, using service: SyncService) async {
    guard holderId != nil else { return }
    while !Task.isCancelled {
      try? await Task.sleep(for: .seconds(20))
      if Task.isCancelled || holderId == nil { return }
      let lease = try? await service.macDesktopRenewLease(laneId: laneId, controllerId: token)
      if lease == nil {
        holderId = nil
        notice = "Control ended."
        return
      }
    }
  }

  /// Local first. The socket call is not awaited by the key or the button:
  /// a wedged connection is the usual reason someone is trying to get out.
  func release(laneId: String, using service: SyncService) {
    guard holderId != nil else { return }
    let id = token
    let button = pressOutstanding ? "left" : nil
    holderId = nil
    pressOutstanding = false
    dragStart = nil
    Task {
      let call = MacDesktopControlWire.call(
        laneId: laneId,
        controllerId: id,
        event: .release(button: button)
      )
      try? await service.macDesktopInput(laneId: laneId, call: call)
      _ = try? await service.macDesktopReturnControl(laneId: laneId, controllerId: id)
    }
  }
}

/// The lane's picture plus, when the host allows it, the finger that drives it.
struct MacDesktopControlPicture: View {
  let laneId: String
  let display: WorkToolsMacDesktopDisplay
  var session: MacDesktopLiveSession?
  var placeholder: UIImage?
  /// Passed to `MacDesktopLivePicture.showsWaitingStatus`.
  var showsPictureStatus: Bool = true
  /// Pinch, pan and double-tap zoom while watching. The full-screen viewer
  /// turns it on. It is off while this picture holds control, because a finger
  /// then belongs to the Mac and the input mapping assumes an unzoomed picture.
  var zoomable: Bool = false
  /// The lease, when the host view offers Take control itself (the viewer's
  /// menu). Nil: the picture keeps its own and draws its own controls.
  var lease: MacDesktopControlHolder?
  /// The picture's corners. The tools sheet's card rounds them; full screen
  /// the picture runs edge to edge.
  var cornerRadius: CGFloat = 12
  /// A single tap on the picture while watching (the viewer's menu).
  var onTap: (() -> Void)?

  @StateObject private var ownLease = MacDesktopControlHolder()

  var body: some View {
    MacDesktopControlPictureBody(
      laneId: laneId,
      display: display,
      session: session,
      placeholder: placeholder,
      showsPictureStatus: showsPictureStatus,
      zoomable: zoomable,
      showsControls: lease == nil,
      cornerRadius: cornerRadius,
      onTap: onTap,
      lease: lease ?? ownLease
    )
  }
}

private struct MacDesktopControlPictureBody: View {
  let laneId: String
  let display: WorkToolsMacDesktopDisplay
  let session: MacDesktopLiveSession?
  let placeholder: UIImage?
  let showsPictureStatus: Bool
  let zoomable: Bool
  let showsControls: Bool
  let cornerRadius: CGFloat
  let onTap: (() -> Void)?
  @ObservedObject var lease: MacDesktopControlHolder

  @ObservedObject private var syncPublishes = SyncMenuSafePublisher.shared
  private var syncService: SyncService { syncPublishes.service }
  @Environment(\.scenePhase) private var scenePhase
  @FocusState private var focused: Bool

  @State private var pictureSize: CGSize = .zero
  @State private var pump = MacDesktopPointerPump()

  private var controlling: Bool { lease.controlling }

  private var zoomActive: Bool { zoomable && !controlling }

  private var geometry: MacDesktopDisplayGeometry? {
    macDesktopDisplayGeometry(display)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      gesturedPicture
        .focusable(controlling)
        .focused($focused)
        .onKeyPress(.escape) {
          guard controlling else { return .ignored }
          releaseNow()
          return .handled
        }
        .onChange(of: controlling) { _, next in
          focused = next
        }
      if showsControls {
        controls
      }
    }
    .task(id: lease.holderId) { await lease.heartbeat(laneId: laneId, using: syncService) }
    .onDisappear { releaseNow() }
    .onChange(of: scenePhase) { _, phase in
      if phase != .active { releaseNow() }
    }
    .onChange(of: syncService.connectionState) { _, state in
      if state != .connected { releaseNow() }
    }
  }

  /// One view tree in every mode. The gesture masks switch the input on and
  /// off, so taking control does not rebuild the display layer. Taking
  /// control turns zoom off, which puts the picture back at 1x.
  private var gesturedPicture: some View {
    measuredPicture
      .highPriorityGesture(drag, including: controlling ? .all : .subviews)
      .livePictureZoom(enabled: zoomActive, onTap: onTap)
  }

  private var measuredPicture: some View {
    pictureBody.background(
      GeometryReader { proxy in
        Color.clear
          .onAppear { pictureSize = proxy.size }
          .onChange(of: proxy.size) { _, size in pictureSize = size }
      }
    )
  }

  @ViewBuilder
  private var pictureBody: some View {
    if let session {
      MacDesktopLivePicture(
        session: session,
        placeholder: placeholder,
        showsWaitingStatus: showsPictureStatus,
        cornerRadius: cornerRadius
      )
    } else if let placeholder {
      Image(uiImage: placeholder)
        .resizable()
        .scaledToFit()
        .frame(maxWidth: .infinity)
        .background(
          Color.black.opacity(0.12),
          in: RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        )
        .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
        .accessibilityLabel("The last captured frame of this lane's macOS desktop")
    }
  }

  private var drag: some Gesture {
    DragGesture(minimumDistance: 0, coordinateSpace: .local)
      .onChanged { value in
        guard controlling, let geometry else { return }
        guard let point = MacDesktopGeometry.displayPoint(
          localX: Double(value.location.x),
          localY: Double(value.location.y),
          view: MacDesktopViewRect(width: pictureSize.width, height: pictureSize.height),
          display: geometry
        ) else { return }
        if lease.dragStart == nil { lease.dragStart = point }
        lease.pressOutstanding = true
        let service = syncService
        let lane = laneId
        let id = lease.token
        pump.push(point) { point in
          let call = MacDesktopControlWire.call(laneId: lane, controllerId: id, event: .move(point))
          try? await service.macDesktopInput(laneId: lane, call: call)
        }
      }
      .onEnded { value in
        let start = lease.dragStart
        lease.dragStart = nil
        lease.pressOutstanding = false
        guard controlling, let geometry else { return }
        guard let point = MacDesktopGeometry.displayPoint(
          localX: Double(value.location.x),
          localY: Double(value.location.y),
          view: MacDesktopViewRect(width: pictureSize.width, height: pictureSize.height),
          display: geometry
        ) else { return }
        let event = MacDesktopControlGesture.ended(from: start, to: point)
        let service = syncService
        let lane = laneId
        let id = lease.token
        Task {
          let call = MacDesktopControlWire.call(laneId: lane, controllerId: id, event: event)
          try? await service.macDesktopInput(laneId: lane, call: call)
        }
      }
  }

  @ViewBuilder
  private var controls: some View {
    if syncService.supportsMacDesktopControl(laneId: laneId) {
      if geometry == nil {
        Text(macDesktopNoGeometryMessage)
          .font(.caption)
          .foregroundStyle(ADEColor.textMuted)
      } else if controlling {
        HStack(spacing: 8) {
          Text("You have control")
            .font(.footnote)
            .foregroundStyle(ADEColor.warning)
          Button("Return to agent") { releaseNow() }
            .font(.footnote)
          Text("Esc")
            .font(.caption2)
            .foregroundStyle(ADEColor.textMuted)
        }
      } else {
        Button(lease.busy ? "Taking control…" : "Take control") {
          Task { await lease.take(laneId: laneId, using: syncService) }
        }
        .font(.footnote)
        .disabled(lease.busy)
      }
      if let notice = lease.notice {
        Text(notice)
          .font(.caption)
          .foregroundStyle(ADEColor.warning)
      }
      if let errorText = lease.errorText {
        Text(errorText)
          .font(.caption)
          .foregroundStyle(ADEColor.warning)
      }
    }
  }

  private func releaseNow() {
    lease.release(laneId: laneId, using: syncService)
  }
}

/// Where the lane's display sits on the host's plane, or nil when the host
/// does not say (control stays off: a click would land on the real screen).
func macDesktopDisplayGeometry(_ display: WorkToolsMacDesktopDisplay?) -> MacDesktopDisplayGeometry? {
  guard let display, let origin = display.origin, display.width > 0, display.height > 0 else { return nil }
  return MacDesktopDisplayGeometry(
    width: Double(display.width),
    height: Double(display.height),
    originX: origin.x,
    originY: origin.y
  )
}

let macDesktopNoGeometryMessage = "This machine's \(Brand.name) doesn't say where the screen sits, so clicks stay off."

// MARK: - Zoom

/// Watch-mode zoom for every live picture on the phone (macOS, App Control):
/// pinch 1x-4x, pan when zoomed, double-tap 1x / 2.5x. The rules are
/// `MacDesktopZoom`; this is the gesture wiring around them.
///
/// The zoomed picture may fill the whole viewer stage, not just its own
/// letterboxed frame: the stage publishes its size with
/// `livePictureViewport()`, and a pan stops where an edge of the picture meets
/// an edge of the stage. Past an edge or a scale limit the picture follows the
/// finger at a fraction and springs back when the gesture ends.
///
/// Turning zoom off, or turning the phone between portrait and landscape,
/// puts the picture back at 1x. Other size changes keep the zoom and settle it
/// inside the new limits.
struct LivePictureZoom: ViewModifier {
  var enabled: Bool
  /// A single tap, told apart from the double-tap zoom (it waits for the
  /// second tap not to come). The viewer's menu.
  var onTap: (() -> Void)?

  @Environment(\.livePictureViewport) private var viewport
  @State private var zoom = MacDesktopZoom.identity
  /// The last magnification seen, so each update applies only its change.
  @State private var lastMagnification: CGFloat = 1
  /// Where the picture was when the current pan began.
  @State private var panStartOffset: CGSize?
  @State private var size: CGSize = .zero

  private static let settleAnimation = Animation.spring(response: 0.32, dampingFraction: 0.86)

  func body(content: Content) -> some View {
    content
      .background(
        GeometryReader { proxy in
          Color.clear
            .onAppear { size = proxy.size }
            .onChange(of: proxy.size) { previous, next in
              size = next
              let turned = (previous.width > previous.height) != (next.width > next.height)
              if turned {
                reset()
              } else {
                zoom = zoom.settled(in: next, viewport: viewport)
              }
            }
        }
      )
      .scaleEffect(zoom.scale)
      .offset(zoom.offset)
      .zIndex(zoom.isZoomed ? 1 : 0)
      .contentShape(Rectangle())
      .gesture(zoomGesture, including: enabled ? .all : .subviews)
      .onChange(of: enabled) { _, on in
        if !on { reset() }
      }
  }

  private var zoomGesture: some Gesture {
    magnify
      .simultaneously(with: pan)
      .simultaneously(with: doubleTap.exclusively(before: singleTap))
  }

  private var singleTap: some Gesture {
    TapGesture(count: 1)
      .onEnded {
        guard enabled, let onTap else { return }
        onTap()
      }
  }

  private var magnify: some Gesture {
    MagnifyGesture()
      .onChanged { value in
        guard enabled, lastMagnification > 0 else { return }
        let factor = value.magnification / lastMagnification
        lastMagnification = value.magnification
        let rawScale = zoom.scale * factor
        // Past the limits the pinch still gives a little, then springs back.
        let softScale = min(max(rawScale, MacDesktopZoom.minScale * 0.85), MacDesktopZoom.maxScale * 1.25)
        let anchored = MacDesktopZoom(scale: zoom.scale, offset: zoom.offset)
          .magnified(by: softScale / zoom.scale, around: value.startLocation, in: size, viewport: viewport)
        zoom = MacDesktopZoom(scale: softScale, offset: anchored.offset)
      }
      .onEnded { _ in
        lastMagnification = 1
        withAnimation(Self.settleAnimation) { zoom = zoom.settled(in: size, viewport: viewport) }
      }
  }

  /// One finger, or the fingers of a pinch, move a zoomed picture. It starts
  /// on the first movement, so the picture never jumps to catch up.
  private var pan: some Gesture {
    DragGesture(minimumDistance: 1, coordinateSpace: .local)
      .onChanged { value in
        guard enabled, zoom.isZoomed else { return }
        let start = panStartOffset ?? zoom.offset
        if panStartOffset == nil { panStartOffset = start }
        let limit = MacDesktopZoom.offsetLimits(scale: zoom.scale, in: size, viewport: viewport)
        zoom.offset = CGSize(
          width: MacDesktopZoom.rubberBand(start.width + value.translation.width, limit: limit.width),
          height: MacDesktopZoom.rubberBand(start.height + value.translation.height, limit: limit.height)
        )
      }
      .onEnded { _ in
        panStartOffset = nil
        withAnimation(Self.settleAnimation) { zoom = zoom.settled(in: size, viewport: viewport) }
      }
  }

  private var doubleTap: some Gesture {
    SpatialTapGesture(count: 2, coordinateSpace: .local)
      .onEnded { value in
        guard enabled else { return }
        withAnimation(Self.settleAnimation) {
          zoom = zoom.toggled(at: value.location, in: size, viewport: viewport)
        }
      }
  }

  private func reset() {
    zoom = .identity
    lastMagnification = 1
    panStartOffset = nil
  }
}

private struct LivePictureViewportKey: EnvironmentKey {
  static let defaultValue: CGSize? = nil
}

extension EnvironmentValues {
  /// The stage a zoomed live picture may fill. Set by `livePictureViewport()`.
  var livePictureViewport: CGSize? {
    get { self[LivePictureViewportKey.self] }
    set { self[LivePictureViewportKey.self] = newValue }
  }
}

/// Measures a viewer's stage, hands its size to the zoomable picture inside,
/// and clips the zoomed picture to the stage.
private struct LivePictureViewportModifier: ViewModifier {
  @State private var stageSize: CGSize?

  func body(content: Content) -> some View {
    content
      .environment(\.livePictureViewport, stageSize)
      .background(
        GeometryReader { proxy in
          Color.clear
            .onAppear { stageSize = proxy.size }
            .onChange(of: proxy.size) { _, next in stageSize = next }
        }
      )
      .clipped()
  }
}

extension View {
  /// See `LivePictureZoom`.
  func livePictureZoom(enabled: Bool, onTap: (() -> Void)? = nil) -> some View {
    modifier(LivePictureZoom(enabled: enabled, onTap: onTap))
  }

  /// Marks a viewer's stage as the area a zoomed live picture may fill.
  func livePictureViewport() -> some View {
    modifier(LivePictureViewportModifier())
  }
}
