import Combine
import SwiftUI
import UIKit

/// `SyncService`'s publishes, held back while a native menu is open.
///
/// SwiftUI rebuilds an open `Menu` (a toolbar's, a header's, a picker's)
/// whenever a view above it re-renders, even when nothing the menu shows
/// changed: the menu flickers, and a scrolled one jumps back to its top. A live
/// machine publishes several times a second, so a long menu (a chat's ⋯, the
/// lane picker) could not be scrolled at all. The screens that hold menus
/// observe this instead of `SyncService`. It forwards every publish, except
/// that while a menu is up it holds them and sends one when the menu closes.
/// Only those screens wait: rows and panes under them that observe
/// `SyncService` themselves stay live.
///
/// It always reads `SyncService.shared` (the app's one instance); an
/// `.environmentObject(syncService)` injection does not reach a view that
/// observes this, so a fixture with its own service must be the last created.
@MainActor
final class SyncMenuSafePublisher: ObservableObject {
  static let shared = SyncMenuSafePublisher()

  private weak var attachedService: SyncService?
  private var subscription: AnyCancellable?
  private var heldPublish: Task<Void, Never>?
  private static let maxHold: Duration = .seconds(60)

  /// The app's sync service (`SyncService.shared`), observed through this
  /// publisher.
  var service: SyncService {
    guard let current = SyncService.shared else {
      preconditionFailure("SyncMenuSafePublisher read before SyncService was created")
    }
    if attachedService !== current { attach(current) }
    return current
  }

  private func attach(_ service: SyncService) {
    attachedService = service
    subscription = service.objectWillChange.sink { [weak self] _ in
      MainActor.assumeIsolated { self?.forward() }
    }
  }

  private func forward() {
    guard heldPublish == nil else { return }
    guard Self.menuIsPresented() else {
      objectWillChange.send()
      return
    }
    // One publish stands for every change made while the menu was up. Held
    // `maxHold` at most, so a menu container that lingers can never freeze
    // the screens: they then update at that pace instead. Long, because the
    // release itself rebuilds an open menu (10 s cut a reader off mid-menu).
    heldPublish = Task { @MainActor [weak self] in
      let started = ContinuousClock.now
      while Self.menuIsPresented(), ContinuousClock.now - started < Self.maxHold {
        try? await Task.sleep(for: .milliseconds(150))
      }
      guard let self else { return }
      self.heldPublish = nil
      self.objectWillChange.send()
    }
  }

  /// A native menu (a `Menu`, a context menu) is up in one of the app's
  /// windows: UIKit adds its container straight to the window while it shows.
  static func menuIsPresented() -> Bool {
    for scene in UIApplication.shared.connectedScenes {
      guard let windowScene = scene as? UIWindowScene,
            windowScene.activationState != .background
      else { continue }
      for window in windowScene.windows where !window.isHidden {
        for view in window.subviews where NSStringFromClass(type(of: view)).contains("ContextMenuContainer") {
          return true
        }
      }
    }
    return false
  }
}

extension SyncService {
  /// Bindings to the service's settable state (`$syncService.x` for a view
  /// that observes it through `SyncMenuSafePublisher`).
  var bindings: ObservedObject<SyncService>.Wrapper {
    ObservedObject(wrappedValue: self).projectedValue
  }
}

/// Publishes once after a native menu closes, for the menus that held an
/// update back while it was open (`ADEMenu`, `adeMenuHold()`).
@MainActor
final class MenuHoldRelease: ObservableObject {
  static let shared = MenuHoldRelease()

  @Published private(set) var revision = 0
  private var watcher: Task<Void, Never>?
  private static let maxHold: Duration = .seconds(60)

  /// A menu skipped an update while a menu was up: publish once it closes.
  func noteHeldUpdate() {
    guard watcher == nil else { return }
    watcher = Task { @MainActor [weak self] in
      let started = ContinuousClock.now
      while SyncMenuSafePublisher.menuIsPresented(), ContinuousClock.now - started < Self.maxHold {
        try? await Task.sleep(for: .milliseconds(150))
      }
      guard let self else { return }
      self.watcher = nil
      self.revision &+= 1
    }
  }
}

/// Holds a view still while a native menu is open.
///
/// `SyncMenuSafePublisher` only holds `SyncService`. A screen also re-renders
/// for its other stores (the machine fleet, the cloud stores, a parent's
/// state), and each re-render rebuilds an open `Menu`: it flickers and a
/// scrolled list snaps back to its top. This skips the view's updates while a
/// menu is up and takes the newest values in one update after it closes.
/// With no menu open it updates exactly as before.
private struct ADEMenuHoldView<Content: View>: View, Equatable {
  let revision: Int
  let content: Content

  nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
    guard lhs.revision == rhs.revision else { return false }
    return MainActor.assumeIsolated {
      guard SyncMenuSafePublisher.menuIsPresented() else { return false }
      MenuHoldRelease.shared.noteHeldUpdate()
      return true
    }
  }

  var body: some View { content }
}

private struct ADEMenuHold<Content: View>: View {
  @ObservedObject private var release = MenuHoldRelease.shared
  let content: Content

  var body: some View {
    ADEMenuHoldView(revision: release.revision, content: content).equatable()
  }
}

extension View {
  /// Keeps this view (a `Menu`, a `.menu` picker, a row with a context
  /// menu) from updating while a native menu is open. See `ADEMenuHoldView`.
  func adeMenuHold() -> some View {
    ADEMenuHold(content: self)
  }
}

/// `Menu`, held still while it is open (see `ADEMenuHoldView`). Use it for
/// every menu in the app: a plain `Menu` flickers and cannot be scrolled when
/// anything above it re-renders.
struct ADEMenu<Label: View, Content: View>: View {
  private let content: Content
  private let label: Label

  init(@ViewBuilder content: () -> Content, @ViewBuilder label: () -> Label) {
    self.content = content()
    self.label = label()
  }

  var body: some View {
    Menu { content } label: { label }
      .adeMenuHold()
  }
}

extension ADEMenu where Label == Text {
  init(_ titleKey: LocalizedStringKey, @ViewBuilder content: () -> Content) {
    self.content = content()
    self.label = Text(titleKey)
  }

  @_disfavoredOverload
  init<S: StringProtocol>(_ title: S, @ViewBuilder content: () -> Content) {
    self.content = content()
    self.label = Text(title)
  }
}

extension View {
  /// `.contextMenu`, with the view held still while the menu is open (see
  /// `ADEMenuHoldView`).
  func adeContextMenu<MenuItems: View>(@ViewBuilder menuItems: () -> MenuItems) -> some View {
    contextMenu(menuItems: menuItems).adeMenuHold()
  }

  func adeContextMenu<MenuItems: View, Preview: View>(
    @ViewBuilder menuItems: () -> MenuItems,
    @ViewBuilder preview: () -> Preview
  ) -> some View {
    contextMenu(menuItems: menuItems, preview: preview).adeMenuHold()
  }
}
