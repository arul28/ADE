import CoreGraphics

/// The hardware notch on one screen, in Cocoa screen points (y up).
public struct NotchMetrics: Equatable, Sendable {
    public var width: CGFloat
    public var height: CGFloat
    public var centerX: CGFloat
    /// The screen's top edge, where the notch hangs from.
    public var top: CGFloat
    /// Drawn by the helper on a screen with no notch (`--simulate-notch`).
    public var simulated: Bool
    /// The screen's top edge in Electron's points (origin at the primary
    /// display's top left, y down); x is the same in both.
    public var electronTop: CGFloat

    public init(width: CGFloat, height: CGFloat, centerX: CGFloat, top: CGFloat, simulated: Bool = false, electronTop: CGFloat = 0) {
        self.width = width
        self.height = height
        self.centerX = centerX
        self.top = top
        self.simulated = simulated
        self.electronTop = electronTop
    }

    /// What DAEX needs to place the quick prompt under the notch, in its own points.
    public var payload: [String: Any] {
        [
            "width": Double(width),
            "height": Double(height),
            "centerX": Double(centerX),
            "top": Double(electronTop),
            "simulated": simulated,
        ]
    }

    /// The notch between the menu bar's two unobscured top areas. Nil on a
    /// screen with no notch (no top inset, or no gap between the areas).
    public static func measure(screenFrame: CGRect, safeAreaTop: CGFloat, topLeftArea: CGRect, topRightArea: CGRect) -> NotchMetrics? {
        guard safeAreaTop > 0, topLeftArea.width > 0, topRightArea.width > 0 else { return nil }
        let width = screenFrame.width - topLeftArea.width - topRightArea.width
        guard width > 40 else { return nil }
        return NotchMetrics(
            width: width,
            height: safeAreaTop,
            centerX: screenFrame.minX + topLeftArea.width + width / 2,
            top: screenFrame.maxY
        )
    }

    /// A 14-inch MacBook Pro's notch, centred on a screen that has none.
    public static func simulated(screenFrame: CGRect) -> NotchMetrics {
        NotchMetrics(width: 185, height: 32, centerX: screenFrame.midX, top: screenFrame.maxY, simulated: true)
    }
}

/// The black shape's size in each state: the notch itself, a peek, the quick
/// prompt, and the "Started" pill whose wings sit beside the notch.
public struct NotchShapeSize: Equatable, Sendable {
    /// The body's width, not counting the ears that flare into the menu bar.
    public var width: CGFloat
    public var height: CGFloat
    public var radius: CGFloat
    public var ear: CGFloat

    public init(width: CGFloat, height: CGFloat, radius: CGFloat, ear: CGFloat) {
        self.width = width
        self.height = height
        self.radius = radius
        self.ear = ear
    }

    /// The window that holds it: the body, both ears, and room for the shadow.
    public var canvas: CGSize {
        CGSize(width: width + ear * 2 + NotchLayout.shadowRoom * 2, height: height + NotchLayout.shadowRoom)
    }
}

public enum NotchLayout {
    public static let shadowRoom: CGFloat = 40
    public static let peekWidth: CGFloat = 452
    public static let rowHeight: CGFloat = 54
    public static let peekBottomPad: CGFloat = 10
    /// Rows a hovered stack lists before the rest fold into "+N more".
    public static let maxRows = 5
    /// The quick prompt's box starts at the screen's top (its first row is the
    /// band beside the notch); the shape wraps it with this much room.
    public static let composeSidePad: CGFloat = 4
    public static let composeBottomPad: CGFloat = 12
    /// Until DAEX reports the box's own size.
    public static let composeDefault = CGSize(width: 680, height: 170)

    public static func closed(_ notch: NotchMetrics) -> NotchShapeSize {
        NotchShapeSize(width: notch.width, height: notch.height, radius: 10, ear: 0)
    }

    public static func peek(_ notch: NotchMetrics, rows: Int) -> NotchShapeSize {
        let shown = min(max(rows, 1), maxRows + (rows > maxRows ? 1 : 0))
        return NotchShapeSize(
            width: max(peekWidth, notch.width + 160),
            height: notch.height + CGFloat(shown) * rowHeight + peekBottomPad,
            radius: 24,
            ear: 12
        )
    }

    /// Holds a box of `content` points that starts at the screen's top.
    public static func compose(_ notch: NotchMetrics, content: CGSize) -> NotchShapeSize {
        let width = min(max(content.width, notch.width + 120), 1200)
        let height = min(max(content.height, notch.height + 60), 900)
        return NotchShapeSize(
            width: width + composeSidePad * 2,
            height: height + composeBottomPad,
            radius: 26,
            ear: 14
        )
    }
}
