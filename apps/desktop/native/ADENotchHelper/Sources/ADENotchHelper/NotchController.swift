import ADENotchHelperCore
import AppKit
import SwiftUI

/// Never key and never main: the app the person works in keeps its place.
/// Borderless panels may sit over the menu bar, so no frame is moved below it.
final class NotchPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

/// Takes the first click, so a peek opens its chat on one press while DAEX is not active.
final class FirstClickHostingView<Content: View>: NSHostingView<Content> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

extension NSWindow {
    /// WindowServer can strand an all-Spaces window on the Space it came up on,
    /// so it never shows over a full-screen app. Clearing the behaviour and
    /// setting it back a beat later rejoins every Space. (Dray Island found
    /// this; the approach is theirs, the code is ours.)
    func rejoinAllSpacesIfLost(tries: Int = 5) {
        guard tries > 0, isVisible, !isOnActiveSpace, !collectionBehavior.isEmpty else { return }
        let behavior = collectionBehavior
        collectionBehavior = []
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
            self.collectionBehavior = behavior
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { self.rejoinAllSpacesIfLost(tries: tries - 1) }
        }
    }
}

@MainActor
final class NotchController {
    let model: NotchModel
    private let simulate: Bool
    /// `--display`: which screen gets the simulated notch.
    private let simulatedDisplay: CGDirectDisplayID?
    private let panel: NotchPanel
    /// `--simulate-notch` only: a still black notch, so a screen with none looks like one that has it.
    private var fakeNotch: NotchPanel?
    private var observers: [NSObjectProtocol] = []
    private var scrollMonitor: Any?
    private var swipe: CGFloat = 0
    var emit: (NotchEvent) -> Void = { _ in } {
        didSet { model.emit = emit }
    }

    init(simulate: Bool, display: CGDirectDisplayID? = nil) {
        self.simulate = simulate
        simulatedDisplay = display
        let screen = Self.simulatedScreen(display)
        model = NotchModel(notch: .simulated(screenFrame: screen?.frame ?? .zero))
        panel = Self.makePanel(level: NSWindow.Level(rawValue: NSWindow.Level.statusBar.rawValue + 1))
        let hosting = FirstClickHostingView(rootView: NotchRoot(model: model))
        // The window's size is the model's call, never the content's.
        hosting.sizingOptions = []
        panel.contentView = hosting

        // A simulated notch is for development, where the screen is being recorded.
        if !simulate { model.quiet = Quiet.now }
        model.setCanvas = { [weak self] size in self?.setCanvas(size) }

        observers.append(NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main
        ) { [weak self] _ in MainActor.assumeIsolated { self?.refreshScreen(initial: false) } })
        observers.append(NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: .main
        ) { [weak self] _ in MainActor.assumeIsolated { self?.panel.rejoinAllSpacesIfLost() } })
        observers.append(NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didWakeNotification, object: nil, queue: .main
        ) { [weak self] _ in MainActor.assumeIsolated { self?.refreshScreen(initial: false) } })

        // A two-finger swipe up over a peek puts it away. Scrolls go to the
        // window under the pointer, key or not, so a local monitor hears them.
        scrollMonitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
            MainActor.assumeIsolated { self?.scrolled(event) }
            return event
        }
    }

    func start() {
        refreshScreen(initial: true)
    }

    func handle(_ command: NotchCommand) {
        model.handle(command)
    }

    private static func makePanel(level: NSWindow.Level) -> NotchPanel {
        let p = NotchPanel(
            contentRect: .zero,
            styleMask: [.borderless, .nonactivatingPanel, .fullSizeContentView],
            backing: .buffered,
            defer: true
        )
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = false
        p.level = level
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        p.isMovable = false
        p.hidesOnDeactivate = false
        p.isReleasedWhenClosed = false
        p.acceptsMouseMovedEvents = true
        p.animationBehavior = .none
        return p
    }

    private static func simulatedScreen(_ display: CGDirectDisplayID?) -> NSScreen? {
        guard let display else { return NSScreen.main ?? NSScreen.screens.first }
        return NSScreen.screens.first {
            ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == display
        }
    }

    /// The built-in screen with a notch; with `--simulate-notch`, the main screen when none has one.
    private func notchedScreen() -> NotchMetrics? {
        var found: NotchMetrics?
        for screen in NSScreen.screens {
            if let m = NotchMetrics.measure(
                screenFrame: screen.frame,
                safeAreaTop: screen.safeAreaInsets.top,
                topLeftArea: screen.auxiliaryTopLeftArea ?? .zero,
                topRightArea: screen.auxiliaryTopRightArea ?? .zero
            ) {
                found = m
                break
            }
        }
        if found == nil, simulate, let screen = Self.simulatedScreen(simulatedDisplay) {
            found = .simulated(screenFrame: screen.frame)
        }
        guard var metrics = found else { return nil }
        // Electron counts y down from the primary display's top.
        let primaryTop = NSScreen.screens.first?.frame.maxY ?? metrics.top
        metrics.electronTop = primaryTop - metrics.top
        return metrics
    }

    private func refreshScreen(initial: Bool) {
        let metrics = notchedScreen()
        let changed = metrics != (model.hasScreen ? model.notch : nil)
        if let metrics {
            model.notch = metrics
            model.hasScreen = true
        } else if model.hasScreen {
            model.hasScreen = false
            model.screenGone()
        }
        placeFakeNotch(metrics)
        if initial {
            emit(.ready(notch: metrics))
        } else if changed {
            emit(.screen(notch: metrics))
        }
    }

    private func placeFakeNotch(_ metrics: NotchMetrics?) {
        guard let metrics, metrics.simulated else {
            fakeNotch?.orderOut(nil)
            return
        }
        let fake = fakeNotch ?? {
            let p = Self.makePanel(level: .statusBar)
            p.ignoresMouseEvents = true
            let view = NSHostingView(rootView: NotchShape(radius: 10, ear: 0).fill(Color.black))
            view.sizingOptions = []
            p.contentView = view
            fakeNotch = p
            return p
        }()
        fake.setFrame(NSRect(
            x: metrics.centerX - metrics.width / 2,
            y: metrics.top - metrics.height,
            width: metrics.width,
            height: metrics.height
        ), display: true)
        fake.orderFrontRegardless()
    }

    private func setCanvas(_ size: CGSize?) {
        guard let size else {
            panel.orderOut(nil)
            return
        }
        let m = model.notch
        // An even width keeps the shape on whole points under the notch's centre.
        let width = (size.width / 2).rounded(.up) * 2
        let frame = NSRect(x: m.centerX - width / 2, y: m.top - size.height, width: width, height: size.height.rounded(.up))
        panel.setFrame(frame, display: true)
        if !panel.isVisible {
            panel.orderFrontRegardless()
            panel.rejoinAllSpacesIfLost()
        }
    }

    private func scrolled(_ event: NSEvent) {
        guard event.window === panel, model.phase == .peek else { return }
        if event.phase == .began { swipe = 0 }
        // Positive is fingers moving up, whichever way the person scrolls.
        let up = event.isDirectionInvertedFromDevice ? -event.scrollingDeltaY : event.scrollingDeltaY
        swipe += up
        if swipe > 36 {
            swipe = 0
            model.swipeAway()
        }
        if event.phase == .ended || event.phase == .cancelled { swipe = 0 }
    }
}
