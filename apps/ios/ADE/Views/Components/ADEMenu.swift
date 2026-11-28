import SwiftUI

/// `Menu`, held still while it is open. Use it, `adeContextMenu` and
/// `adeMenuHold()` for every menu in the app; never a plain `Menu` or
/// `.contextMenu` (CI greps for them).
///
/// SwiftUI rebuilds an open menu whenever a view above it re-renders: the menu
/// flickers and a scrolled list snaps back to its top. `SyncMenuSafePublisher`
/// only holds `SyncService`; a screen also re-renders for its other stores
/// (the machine fleet, the cloud stores, a parent's state). A held menu skips
/// its updates while a native menu is open and takes the newest values in one
/// update once it closes.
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
  /// Holds this view (a `.menu` picker, a row with a context menu) still while
  /// a native menu is open. See `ADEMenu`.
  func adeMenuHold() -> some View {
    ADEMenuHold(content: self)
  }

  /// `.contextMenu`, held still while the menu is open. See `ADEMenu`.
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

/// Publishes once after a native menu closes, for the views that skipped an
/// update while it was open.
@MainActor
final class MenuHoldRelease: ObservableObject {
  static let shared = MenuHoldRelease()

  @Published private(set) var revision = 0
  private var watcher: Task<Void, Never>?

  func noteHeldUpdate() {
    guard watcher == nil else { return }
    guard let held = SyncMenuSafePublisher.presentedMenu() else {
      revision &+= 1
      return
    }
    watcher = Task { @MainActor [weak self] in
      await SyncMenuSafePublisher.menuClosed(holding: held)
      guard let self else { return }
      self.watcher = nil
      self.revision &+= 1
    }
  }
}

private struct ADEMenuHold<Content: View>: View {
  @ObservedObject private var release = MenuHoldRelease.shared
  let content: Content

  var body: some View {
    ADEMenuHoldView(revision: release.revision, content: content).equatable()
  }
}

/// Equal (so SwiftUI skips the update) only while a menu is open and no
/// release has happened since the last update.
private struct ADEMenuHoldView<Content: View>: View, Equatable {
  let revision: Int
  let content: Content

  nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
    guard lhs.revision == rhs.revision, Thread.isMainThread else { return false }
    return MainActor.assumeIsolated {
      guard SyncMenuSafePublisher.menuIsPresented() else { return false }
      MenuHoldRelease.shared.noteHeldUpdate()
      return true
    }
  }

  var body: some View { content }
}
