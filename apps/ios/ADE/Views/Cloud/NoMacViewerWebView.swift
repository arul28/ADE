import SwiftUI
import WebKit

/// The one site a NoMac viewer page comes from and stays on.
let cloudNoMacHost = "nomac.app"

/// A page on NoMac's own site, over https.
func cloudIsNoMacPage(_ url: URL) -> Bool {
  url.scheme?.lowercased() == "https" && url.host?.lowercased() == cloudNoMacHost
}

/// A viewer page (the DAEX Cloud iPhone's, or a DAEX Cloud Mac's screen) in a web view that
/// can go nowhere else: no new windows, no link previews, no page `allowsNavigation` refuses.
struct NoMacViewerWebView: UIViewRepresentable {
  let url: URL
  /// False: the page takes no touches (watch only).
  var interactive = true
  let allowsNavigation: (URL) -> Bool
  /// The page failed to load. A load the app itself replaced is no failure.
  let onLoadError: (Error) -> Void
  /// iOS ended the page's process. Nil: the page loads again as it is.
  var onProcessEnded: (() -> Void)?
  /// The page's own status line, every few seconds; empty when it has none.
  var onStatus: ((String) -> Void)?

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> WKWebView {
    let webView = WorkSandboxedWebView.make(
      frame: .zero,
      configuration: WorkSandboxedWebView.configuration(),
      navigationDelegate: context.coordinator
    )
    webView.isUserInteractionEnabled = interactive
    webView.load(URLRequest(url: url))
    if onStatus != nil { context.coordinator.readStatus(of: webView) }
    return webView
  }

  func updateUIView(_ webView: WKWebView, context: Context) {
    let loaded = context.coordinator.view.url
    context.coordinator.view = self
    // A hardware keyboard must stop reaching the page too.
    if webView.isUserInteractionEnabled, !interactive { webView.endEditing(true) }
    webView.isUserInteractionEnabled = interactive
    if loaded != url { webView.load(URLRequest(url: url)) }
  }

  static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
    coordinator.statusTask?.cancel()
    webView.stopLoading()
    webView.navigationDelegate = nil
    webView.uiDelegate = nil
    // Closes the page's connection now, not when the web view is freed.
    webView.loadHTMLString("", baseURL: nil)
  }

  @MainActor
  final class Coordinator: NSObject, WKNavigationDelegate {
    var view: NoMacViewerWebView
    var statusTask: Task<Void, Never>?

    init(_ view: NoMacViewerWebView) {
      self.view = view
    }

    func webView(
      _ webView: WKWebView,
      decidePolicyFor navigationAction: WKNavigationAction,
      decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
      // A frame of the page's own is not the viewer navigating.
      if navigationAction.targetFrame?.isMainFrame == false {
        decisionHandler(.allow)
        return
      }
      guard let url = navigationAction.request.url, view.allowsNavigation(url) else {
        decisionHandler(.cancel)
        return
      }
      decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
      failed(error)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
      failed(error)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
      if let ended = view.onProcessEnded { ended() } else { webView.reload() }
    }

    func readStatus(of webView: WKWebView) {
      statusTask = Task { [weak self, weak webView] in
        while !Task.isCancelled {
          try? await Task.sleep(for: .seconds(4))
          guard !Task.isCancelled, let webView else { return }
          let status = try? await webView.evaluateJavaScript(
            "document.querySelector('[role=status]')?.textContent ?? ''",
            in: nil,
            contentWorld: .defaultClient
          ) as? String
          guard !Task.isCancelled, let status else { continue }
          self?.view.onStatus?(status)
        }
      }
    }

    private func failed(_ error: Error) {
      let ns = error as NSError
      if ns.domain == NSURLErrorDomain, ns.code == NSURLErrorCancelled { return }
      view.onLoadError(error)
    }
  }
}
