import AppKit

/// Keeps a DAEX Cloud Mac's screen from ever being still.
///
/// NoMac films the Mac from outside it and sends a viewer its first picture
/// with the next change on the screen. On a still desktop that was the menu
/// bar clock's next minute, so a viewer that opened waited up to a minute and
/// often gave up first. One nearly clear pixel changes every second instead.
///
/// Screen captures made inside the Mac leave it out (`CaptureEngine.filter`;
/// newer macOS ignores `sharingType`), so a recording still cuts its still
/// moments.
enum ScreenPulse {
    private static var window: NSWindow?
    /// The pixel's window; nil where there is none.
    private(set) static var windowId: CGWindowID?

    /// Main thread. Once per process: the pixel goes when the driver does.
    static func start() {
        guard window == nil, let screen = NSScreen.screens.first else { return }
        let pixel = NSWindow(
            contentRect: NSRect(origin: screen.frame.origin, size: NSSize(width: 1, height: 1)),
            styleMask: .borderless,
            backing: .buffered,
            defer: false
        )
        pixel.isOpaque = false
        pixel.hasShadow = false
        pixel.ignoresMouseEvents = true
        pixel.sharingType = .none
        pixel.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.maximumWindow)))
        pixel.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary, .ignoresCycle]
        pixel.backgroundColor = .clear
        pixel.orderFrontRegardless()
        window = pixel
        windowId = CGWindowID(pixel.windowNumber)

        var light = false
        let timer = Timer(timeInterval: 1, repeats: true) { _ in
            light.toggle()
            pixel.backgroundColor = NSColor(white: light ? 1 : 0, alpha: 0.02)
        }
        RunLoop.main.add(timer, forMode: .common)
    }
}
