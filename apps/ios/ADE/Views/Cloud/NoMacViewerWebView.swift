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

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  func makeUIView(context: Context) -> WKWebView {
    let webView = WorkSandboxedWebView.make(
      frame: .zero,
      configuration: WorkSandboxedWebView.configuration(),
      navigationDelegate: context.coordinator
    )
    webView.isUserInteractionEnabled = interactive
    webView.load(URLRequest(url: url))
    return webView
  }

  func updateUIView(_ webView: WKWebView, context: Context) {
    let loaded = context.coordinator.view.url
    context.coordinator.view = self
    webView.isUserInteractionEnabled = interactive
    if loaded != url { webView.load(URLRequest(url: url)) }
  }

  static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
    webView.stopLoading()
    webView.navigationDelegate = nil
    webView.uiDelegate = nil
  }

  @MainActor
  final class Coordinator: NSObject, WKNavigationDelegate {
    var view: NoMacViewerWebView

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

    private func failed(_ error: Error) {
      let ns = error as NSError
      if ns.domain == NSURLErrorDomain, ns.code == NSURLErrorCancelled { return }
      view.onLoadError(error)
    }
  }
}
