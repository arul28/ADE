import ADENotchHelperCore
import AppKit
import Observation
import SwiftUI

enum NotchPhase: Equatable {
    case hidden
    case peek
    /// DAEX's quick prompt window sits inside the shape; the helper draws only the black.
    case compose
}

/// What the notch shows and every move between states. DAEX decides what
/// deserves a peek; this decides how it arrives, stacks, waits and leaves.
///
/// Every move is two steps on a spring: the shape changes size first and its
/// content fades in once it has room, and the other way round on the way out.
/// A move started mid-flight takes over from wherever the shape is, so a
/// peek landing while the last one shrinks springs back open instead of
/// queueing behind it. `generation` drops the delayed steps of a move another
/// one replaced.
@Observable @MainActor
final class NotchModel {
    var notch: NotchMetrics
    private(set) var phase: NotchPhase = .hidden
    /// The shape stands at its phase's size; false is the bare notch.
    private(set) var open = false
    private(set) var contentVisible = false
    /// Newest first.
    private(set) var items: [PeekItem] = []
    private(set) var hovering = false
    /// A hovered stack lists every row instead of the newest with "+N".
    private(set) var listOpen = false
    /// The quick prompt's box, in points, as DAEX last reported it.
    private(set) var composeContent: CGSize = NotchLayout.composeDefault
    var peekSeconds: Double = 5
    var sound = false
    /// No notched screen: peeks go back to DAEX, which posts its banner.
    var hasScreen = true

    /// Whether macOS holds banners back now (`Quiet`).
    @ObservationIgnored var quiet: () -> Bool = { false }
    @ObservationIgnored var emit: (NotchEvent) -> Void = { _ in }
    /// Sizes the window to hold the shape; nil takes it off screen.
    @ObservationIgnored var setCanvas: (CGSize?) -> Void = { _ in }
    @ObservationIgnored private var canvas: CGSize = .zero
    @ObservationIgnored private var clock: Task<Void, Never>?
    @ObservationIgnored private var generation = 0
    /// The state the last move goes to; `phase` follows once the old content has faded.
    @ObservationIgnored private var target: NotchPhase = .hidden
    /// A collapse is under way; its rows are already reported gone.
    @ObservationIgnored private var closing = false
    /// Peeks that landed while the quick prompt was open; they show once it closes.
    @ObservationIgnored private var pending: [PeekItem] = []

    /// Reduce motion (System Settings › Accessibility): short fades in place of the springs' bounce.
    static var reduceMotion: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }
    static var grow: Animation { reduceMotion ? .easeOut(duration: 0.18) : .spring(duration: 0.44, bounce: 0.24) }
    static var shrink: Animation { reduceMotion ? .easeIn(duration: 0.14) : .spring(duration: 0.34, bounce: 0) }
    static var morph: Animation { reduceMotion ? .easeInOut(duration: 0.18) : .spring(duration: 0.38, bounce: 0.16) }
    static let fadeIn = Animation.easeOut(duration: 0.18)
    static let fadeOut = Animation.easeOut(duration: 0.08)
    /// A hover that leaves gives the peek this much longer.
    static let afterHover = 2.5

    init(notch: NotchMetrics) {
        self.notch = notch
    }

    var shape: NotchShapeSize { size(for: phase, open: open, listOpen: listOpen) }

    private func size(for phase: NotchPhase, open: Bool = true, listOpen: Bool = false) -> NotchShapeSize {
        guard open else { return NotchLayout.closed(notch) }
        switch phase {
        case .hidden: return NotchLayout.closed(notch)
        case .peek: return NotchLayout.peek(notch, rows: listOpen ? items.count : 1)
        case .compose: return NotchLayout.compose(notch, content: composeContent)
        }
    }

    // MARK: Commands

    func handle(_ command: NotchCommand) {
        switch command {
        case .peek(let item): peek(item)
        case .dismiss:
            guard target == .peek else { return }
            let ids = items.map(\.id)
            collapse()
            emit(.dismissed(ids: ids, reason: "dismiss"))
        case .composeOpen(let width, let height): composeOpen(width: width, height: height)
        case .composeResize(let width, let height): composeResize(width: width, height: height)
        case .composeClose: composeClose()
        case .settings(let seconds, let sound):
            if let seconds, seconds.isFinite { peekSeconds = min(max(seconds, 2), 30) }
            if let sound { self.sound = sound }
        case .quit: NSApp.terminate(nil)
        }
    }

    func peek(_ item: PeekItem) {
        guard hasScreen else {
            emit(.dropped(id: item.id, reason: "no-notch"))
            return
        }
        guard !quiet() else {
            emit(.dropped(id: item.id, reason: "quiet"))
            return
        }
        switch target {
        case .compose:
            pending.removeAll { $0.id == item.id }
            pending.append(item)
        case .peek where !closing:
            // Several at once are one peek: the newest on top, "+N" beside it.
            if hovering { fitCanvas(NotchLayout.peek(notch, rows: items.count + 1)) }
            withAnimation(Self.morph) {
                items.removeAll { $0.id == item.id }
                items.insert(item, at: 0)
                if hovering { listOpen = items.count > 1 }
            }
            reportShown()
            restartClock()
        default:
            // From nothing, or over a peek on its way out (whose rows were
            // already reported gone).
            items = [item]
            if sound { NSSound(named: "Pop")?.play() }
            expand(to: .peek)
            restartClock()
        }
    }

    func open(_ item: PeekItem) {
        guard target == .peek else { return }
        let others = items.map(\.id).filter { $0 != item.id }
        emit(.open(id: item.id))
        if !others.isEmpty { emit(.dismissed(ids: others, reason: "open")) }
        collapse()
    }

    /// A two-finger swipe up over the peek puts it away.
    func swipeAway() {
        guard target == .peek, open else { return }
        let ids = items.map(\.id)
        collapse()
        emit(.dismissed(ids: ids, reason: "swipe"))
    }

    func setHovering(_ value: Bool) {
        guard target == .peek, open else {
            hovering = false
            return
        }
        guard value != hovering else { return }
        hovering = value
        if value {
            clock?.cancel()
            guard items.count > 1 else { return }
            fitCanvas(NotchLayout.peek(notch, rows: items.count))
            withAnimation(Self.morph) { listOpen = true }
            reportShown()
        } else {
            if listOpen {
                withAnimation(Self.morph) { listOpen = false }
                let g = generation
                after(0.4, g) { self.settleCanvas() }
            }
            restartClock(Self.afterHover)
        }
    }

    private func composeOpen(width: Double?, height: Double?) {
        guard hasScreen else { return }
        composeContent = CGSize(
            width: width.map { CGFloat($0) } ?? composeContent.width,
            height: height.map { CGFloat($0) } ?? composeContent.height
        )
        if target == .peek, !closing {
            if contentVisible {
                // The quick prompt takes the notch; what the peek showed is still in Focus.
                emit(.dismissed(ids: items.map(\.id), reason: "compose"))
            } else {
                // Nobody saw it yet: it shows once the quick prompt closes.
                pending.append(contentsOf: items.reversed())
                items = []
            }
        }
        clock?.cancel()
        hovering = false
        listOpen = false
        expand(to: .compose)
    }

    private func composeResize(width: Double?, height: Double) {
        let next = CGSize(width: width.map { CGFloat($0) } ?? composeContent.width, height: CGFloat(height))
        guard next != composeContent else { return }
        guard phase == .compose, !closing else {
            composeContent = next
            return
        }
        fitCanvas(NotchLayout.compose(notch, content: next))
        withAnimation(Self.morph) { composeContent = next }
        let g = generation
        after(0.42, g) { self.settleCanvas() }
    }

    private func composeClose() {
        guard target == .compose, !closing else { return }
        collapse()
    }

    // MARK: Moves

    private func expand(to next: NotchPhase) {
        generation += 1
        target = next
        closing = false
        let g = generation
        if phase == .hidden || !open {
            // From the bare notch (or from a shrink still under way): grow, then fill.
            phase = next
            contentVisible = false
            fitCanvas(size(for: next))
            DispatchQueue.main.async { [weak self] in
                MainActor.assumeIsolated {
                    guard let self, self.generation == g else { return }
                    withAnimation(Self.grow) { self.open = true }
                    self.after(0.12, g) { self.reveal() }
                    self.after(0.5, g) { self.settleCanvas() }
                }
            }
        } else {
            // One open state into another: empty, change size, fill again.
            withAnimation(Self.fadeOut) { contentVisible = false }
            after(0.08, g) {
                self.fitCanvas(self.size(for: next))
                withAnimation(Self.morph) { self.phase = next }
                self.after(0.14, g) { self.reveal() }
                self.after(0.45, g) { self.settleCanvas() }
            }
        }
    }

    private func reveal() {
        withAnimation(Self.fadeIn) { contentVisible = true }
        reportShown()
    }

    /// Tells DAEX which rows have their text on screen: not the ones behind "+N".
    private func reportShown() {
        guard contentVisible, target == .peek else { return }
        emit(.shown(ids: items.prefix(listOpen ? NotchLayout.maxRows : 1).map(\.id)))
    }

    private func collapse() {
        generation += 1
        closing = true
        let g = generation
        clock?.cancel()
        hovering = false
        withAnimation(Self.fadeOut) { contentVisible = false }
        after(0.07, g) {
            withAnimation(Self.shrink) {
                self.open = false
                self.listOpen = false
            }
            self.after(0.36, g) {
                self.phase = .hidden
                self.target = .hidden
                self.closing = false
                self.items = []
                self.canvas = .zero
                self.setCanvas(nil)
                self.showPending()
            }
        }
    }

    private func showPending() {
        guard !pending.isEmpty else { return }
        let next = pending
        pending = []
        for item in next { peek(item) }
    }

    /// The screen lost its notch (lid closed, display gone): off at once, no animation.
    func screenGone() {
        generation += 1
        clock?.cancel()
        for item in items + pending { emit(.dropped(id: item.id, reason: "no-notch")) }
        pending = []
        items = []
        phase = .hidden
        target = .hidden
        closing = false
        open = false
        contentVisible = false
        hovering = false
        listOpen = false
        canvas = .zero
        setCanvas(nil)
    }

    private func restartClock(_ seconds: Double? = nil) {
        clock?.cancel()
        guard !hovering else { return }
        let wait = seconds ?? peekSeconds
        clock = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard !Task.isCancelled, let self, self.target == .peek, !self.hovering else { return }
            let ids = self.items.map(\.id)
            self.collapse()
            self.emit(.dismissed(ids: ids, reason: "timeout"))
        }
    }

    // MARK: Window

    /// Grows the window to hold `shape` as well as what it holds now, before a
    /// move starts, so nothing is clipped mid-spring.
    private func fitCanvas(_ shape: NotchShapeSize) {
        let c = shape.canvas
        let next = CGSize(width: max(canvas.width, c.width), height: max(canvas.height, c.height))
        guard next != canvas else { return }
        canvas = next
        setCanvas(next)
    }

    /// Shrinks the window to the shape once a move has settled, so it never
    /// holds more of the menu bar than the shape covers.
    private func settleCanvas() {
        guard phase != .hidden else { return }
        let c = shape.canvas
        guard c != canvas else { return }
        canvas = c
        setCanvas(c)
    }

    private func after(_ seconds: Double, _ g: Int, _ body: @escaping @MainActor () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in
            MainActor.assumeIsolated {
                guard let self, self.generation == g else { return }
                body()
            }
        }
    }
}
