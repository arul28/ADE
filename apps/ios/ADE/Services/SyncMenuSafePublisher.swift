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
    guard let held = Self.presentedMenu() else {
      objectWillChange.send()
      return
    }
    // One publish stands for every change made while the menu was up.
    heldPublish = Task { @MainActor [weak self] in
      await Self.menuClosed(holding: held)
      guard let self else { return }
      self.heldPublish = nil
      self.objectWillChange.send()
    }
  }

  /// A native menu (a `Menu`, a context menu) is up in one of the app's
  /// windows: UIKit adds its container straight to the window while it shows.
  static func menuIsPresented() -> Bool {
    presentedMenu() != nil
  }

  private static var presentedMenuCache: (at: CFTimeInterval, menu: ObjectIdentifier?) = (-1, nil)

  /// The visible menu container, if any. Cached for one frame: every held
  /// menu asks on each update (`ADEMenu`).
  static func presentedMenu() -> ObjectIdentifier? {
    let now = CACurrentMediaTime()
    if now - presentedMenuCache.at < 0.008 { return presentedMenuCache.menu }
    var found: ObjectIdentifier?
    search: for scene in UIApplication.shared.connectedScenes {
      guard let windowScene = scene as? UIWindowScene,
            windowScene.activationState != .background
      else { continue }
      for window in windowScene.windows where !window.isHidden {
        for view in window.subviews
        where !view.isHidden && view.alpha > 0.01
          && NSStringFromClass(type(of: view)).contains("ContextMenuContainer") {
          found = ObjectIdentifier(view)
          break search
        }
      }
    }
    presentedMenuCache = (now, found)
    return found
  }

  /// Returns once the menu open now closes, or another menu replaces it (so a
  /// second menu opened right after the first shows fresh values), and after
  /// `maxHold` at most: a container that lingers can never freeze the screens.
  /// Long, because the release itself rebuilds an open menu (10 s cut a
  /// reader off mid-menu).
  /// `held` is read when the hold starts, so a menu that replaces it before
  /// the waiting task runs still ends the wait.
  static func menuClosed(holding held: ObjectIdentifier) async {
    let started = ContinuousClock.now
    while presentedMenu() == held, ContinuousClock.now - started < maxHold {
      try? await Task.sleep(for: .milliseconds(150))
    }
  }
}

extension SyncService {
  /// Bindings to the service's settable state (`$syncService.x` for a view
  /// that observes it through `SyncMenuSafePublisher`).
  var bindings: ObservedObject<SyncService>.Wrapper {
    ObservedObject(wrappedValue: self).projectedValue
  }
}

