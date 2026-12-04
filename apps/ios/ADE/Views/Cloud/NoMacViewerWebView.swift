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
    if loaded != url {
      if onStatus != nil { context.coordinator.keepPicture(of: webView) }
      webView.load(URLRequest(url: url))
    }
  }

  static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
    coordinator.statusTask?.cancel()
    coordinator.dropPicture()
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
    /// The last picture of the page before, over the new page until that one draws.
    private var picture: UIView?
    private var pictureTask: Task<Void, Never>?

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

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
      guard picture != nil else { return }
      pictureTask?.cancel()
      pictureTask = Task { [weak self, weak webView] in
        // Past this the page's own line says why there is no picture.
        for _ in 0..<20 {
          try? await Task.sleep(for: .milliseconds(400))
          guard !Task.isCancelled, let webView else { return }
          let drawn = try? await webView.evaluateJavaScript(
            """
            (() => {
              const canvas = document.querySelector("canvas");
              const line = document.querySelector("[role=status]")?.textContent ?? "";
              return Boolean(canvas) && (!line || /watching now/i.test(line) || Number(canvas.dataset.fps) > 0);
            })()
            """,
            in: nil,
            contentWorld: .defaultClient
          ) as? Bool
          guard !Task.isCancelled else { return }
          if drawn == true { break }
        }
        self?.dropPicture()
      }
    }

    func keepPicture(of webView: WKWebView) {
      pictureTask?.cancel()
      // A page that never drew has no picture of its own: the one before stays.
      guard picture == nil else { return }
      let bounds = webView.bounds
      guard !bounds.isEmpty else { return }
      // A bitmap: `snapshotView` copies a web page's live layers, which a turn of the phone cuts off.
      var drawn = false
      let image = UIGraphicsImageRenderer(bounds: bounds).image { _ in
        drawn = webView.drawHierarchy(in: bounds, afterScreenUpdates: false)
      }
      guard drawn else { return }
      let still = UIImageView(image: image)
      still.frame = bounds
      still.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      still.contentMode = .scaleAspectFit
      still.backgroundColor = .black
      webView.addSubview(still)
      picture = still
    }

    func dropPicture() {
      pictureTask?.cancel()
      pictureTask = nil
      picture?.removeFromSuperview()
      picture = nil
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
      dropPicture()
      view.onLoadError(error)
    }
  }
}
