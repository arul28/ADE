import ADENotchHelperCore
import AppKit
import SwiftUI

/// The notch grown downward. Its top corners flare out into the menu bar the
/// way the hardware notch meets the screen's edge (`ear`); its bottom corners
/// are continuous curves. There is no edge along the top: that is the
/// screen's, and a line there reads as a border on the menu bar.
struct NotchShape: Shape {
    var radius: CGFloat
    var ear: CGFloat

    var animatableData: AnimatablePair<CGFloat, CGFloat> {
        get { AnimatablePair(radius, ear) }
        set {
            radius = newValue.first
            ear = newValue.second
        }
    }

    func path(in rect: CGRect) -> Path {
        let e = max(0, min(ear, rect.width / 4, rect.height / 2))
        let r = max(0, min(radius, rect.height - e, (rect.width - 2 * e) / 2))
        // How far a corner's handles reach: 0.55 is a circle; more is the softer, continuous kind.
        let k: CGFloat = 0.62
        let left = rect.minX + e, right = rect.maxX - e
        var p = Path()
        p.move(to: CGPoint(x: rect.minX, y: rect.minY))
        p.addQuadCurve(to: CGPoint(x: left, y: rect.minY + e), control: CGPoint(x: left, y: rect.minY))
        p.addLine(to: CGPoint(x: left, y: rect.maxY - r))
        p.addCurve(
            to: CGPoint(x: left + r, y: rect.maxY),
            control1: CGPoint(x: left, y: rect.maxY - r * (1 - k)),
            control2: CGPoint(x: left + r * (1 - k), y: rect.maxY)
        )
        p.addLine(to: CGPoint(x: right - r, y: rect.maxY))
        p.addCurve(
            to: CGPoint(x: right, y: rect.maxY - r),
            control1: CGPoint(x: right - r * (1 - k), y: rect.maxY),
            control2: CGPoint(x: right, y: rect.maxY - r * (1 - k))
        )
        p.addLine(to: CGPoint(x: right, y: rect.minY + e))
        p.addQuadCurve(to: CGPoint(x: rect.maxX, y: rect.minY), control: CGPoint(x: right, y: rect.minY))
        p.closeSubpath()
        return p
    }
}

enum NotchPalette {
    static let needsYou = Color(hex: "#FFB43A")
    static let done = Color(hex: "#4ADE80")
    static let failed = Color(hex: "#FF6B6B")
    static let quiet = Color.white.opacity(0.5)
    /// DAEX's diff colours (`text-emerald-400`, `text-red-400`).
    static let insertions = Color(hex: "#34D399")
    static let deletions = Color(hex: "#F87171")
}

extension Color {
    init(hex: String) {
        self.init(nsColor: NSColor(hex: hex) ?? .white)
    }
}

extension NSColor {
    convenience init?(hex: String) {
        var text = hex.trimmingCharacters(in: .whitespaces)
        if text.hasPrefix("#") { text.removeFirst() }
        guard text.count == 6, let value = UInt32(text, radix: 16) else { return nil }
        self.init(
            srgbRed: CGFloat((value >> 16) & 0xFF) / 255,
            green: CGFloat((value >> 8) & 0xFF) / 255,
            blue: CGFloat(value & 0xFF) / 255,
            alpha: 1
        )
    }

    /// DAEX's `toneText`: a chosen colour lifted toward the text colour so it reads on a dark page.
    static func tone(_ hex: String?) -> Color {
        guard let hex, let color = NSColor(hex: hex) else { return .white.opacity(0.7) }
        return Color(nsColor: color.blended(withFraction: 0.28, of: .white) ?? color)
    }
}

struct NotchRoot: View {
    let model: NotchModel

    var body: some View {
        let s = model.shape
        NotchShape(radius: s.radius, ear: s.ear)
            .fill(Color.black)
            .frame(width: s.width + s.ear * 2, height: s.height)
            .overlay(alignment: .top) {
                content
                    .frame(width: s.width, height: s.height, alignment: .top)
                    .clipped()
                    .opacity(model.contentVisible ? 1 : 0)
            }
            .shadow(color: .black.opacity(model.open ? 0.35 : 0), radius: 14, y: 6)
            .contentShape(NotchShape(radius: s.radius, ear: s.ear))
            .onHover { model.setHovering($0) }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .peek:
            PeekList(model: model)
                .padding(.top, model.notch.height)
        case .hidden, .compose:
            // The quick prompt's own window draws the box over this.
            EmptyView()
        }
    }
}

struct PeekList: View {
    let model: NotchModel

    var body: some View {
        VStack(spacing: 0) {
            if model.listOpen {
                ForEach(model.items.prefix(NotchLayout.maxRows)) { item in
                    PeekRow(item: item, more: 0) { model.open(item) }
                        .transition(.opacity)
                }
                if model.items.count > NotchLayout.maxRows {
                    Text("+\(model.items.count - NotchLayout.maxRows) more in Focus")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(.white.opacity(0.45))
                        .frame(height: NotchLayout.rowHeight)
                }
            } else if let first = model.items.first {
                PeekRow(item: first, more: model.items.count - 1) { model.open(first) }
                    .id(first.id)
                    .transition(.asymmetric(
                        insertion: .move(edge: .top).combined(with: .opacity),
                        removal: .opacity
                    ))
            }
        }
        .padding(.horizontal, 8)
    }
}

struct PeekRow: View {
    let item: PeekItem
    /// Others behind this one in a stack, shown as "+N".
    let more: Int
    let open: () -> Void
    @State private var hover = false

    var body: some View {
        HStack(spacing: 12) {
            AvatarMark(item: item)
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 8) {
                    Text(item.title)
                        .font(.system(size: 13.5, weight: .semibold))
                        .foregroundStyle(.white)
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    if let machine = item.machine {
                        MachineTag(machine: machine)
                    }
                    if more > 0 {
                        Text("+\(more)")
                            .font(.system(size: 11, weight: .semibold).monospacedDigit())
                            .foregroundStyle(.white.opacity(0.9))
                            .padding(.horizontal, 7)
                            .frame(height: 18)
                            .background(Capsule().fill(.white.opacity(0.16)))
                            .contentTransition(.numericText())
                    }
                }
                HStack(spacing: 9) {
                    StatusLabel(kind: item.kind)
                    if let lane = item.lane {
                        LaneTag(name: lane, color: item.laneColor)
                    }
                    if item.insertions != nil || item.deletions != nil {
                        DiffTag(insertions: item.insertions ?? 0, deletions: item.deletions ?? 0)
                    }
                    if !item.detail.isEmpty {
                        Text(item.detail)
                            .foregroundStyle(.white.opacity(0.55))
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                }
                .font(.system(size: 12))
                .lineLimit(1)
            }
        }
        .padding(.horizontal, 10)
        .frame(height: NotchLayout.rowHeight)
        .background(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(.white.opacity(hover ? 0.08 : 0))
        )
        .contentShape(Rectangle())
        .onHover { hover = $0 }
        .onTapGesture(perform: open)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(.default, open)
        .animation(.easeOut(duration: 0.12), value: hover)
    }
}

struct StatusLabel: View {
    let kind: PeekItem.Kind

    var body: some View {
        switch kind {
        case .needsYou:
            HStack(spacing: 5) {
                Circle().fill(NotchPalette.needsYou).frame(width: 6, height: 6)
                Text("Needs you").fontWeight(.medium).foregroundStyle(NotchPalette.needsYou)
            }
        case .done:
            HStack(spacing: 4) {
                Image(systemName: "checkmark").font(.system(size: 9, weight: .heavy))
                Text("Done").fontWeight(.medium)
            }
            .foregroundStyle(NotchPalette.done)
        case .failed:
            HStack(spacing: 4) {
                Image(systemName: "xmark").font(.system(size: 9, weight: .heavy))
                Text("Failed").fontWeight(.medium)
            }
            .foregroundStyle(NotchPalette.failed)
        case .settled:
            HStack(spacing: 4) {
                Image(systemName: "archivebox").font(.system(size: 10, weight: .semibold))
                Text("Settled").fontWeight(.medium)
            }
            .foregroundStyle(NotchPalette.quiet)
        case .summary:
            EmptyView()
        }
    }
}

/// The lane as DAEX's lane chip draws it: the branch icon and the name, in the lane's colour.
struct LaneTag: View {
    let name: String
    let color: String?

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: "arrow.triangle.branch").font(.system(size: 10, weight: .semibold))
            Text(name).fontWeight(.medium)
        }
        .foregroundStyle(NSColor.tone(color))
    }
}

/// A diff as DAEX draws every diff: green +N, red −N.
struct DiffTag: View {
    let insertions: Int
    let deletions: Int

    var body: some View {
        HStack(spacing: 5) {
            Text("+\(insertions)").foregroundStyle(NotchPalette.insertions)
            Text("−\(deletions)").foregroundStyle(NotchPalette.deletions)
        }
        .font(.system(size: 12, weight: .medium).monospacedDigit())
    }
}

/// The computer a chat runs on: DAEX Cloud's logo and its OS, or one of the
/// person's own computers drawn as the kind of computer it is, in its colour.
struct MachineTag: View {
    let machine: PeekMachine

    var body: some View {
        HStack(spacing: 5) {
            if machine.cloud {
                if let logo = CloudLogo.image {
                    Image(nsImage: logo).resizable().scaledToFit().frame(width: 17, height: 11)
                }
                Text(machine.name)
                if let mark = PlatformMarks.image(machine.platform.rawValue) {
                    Image(nsImage: mark)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 10, height: 10)
                        .foregroundStyle(.white.opacity(0.6))
                }
            } else {
                Image(systemName: deviceSymbol)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(machine.color.map { Color(hex: $0) } ?? .white.opacity(0.7))
                Text(machine.name)
            }
        }
        .font(.system(size: 11, weight: .medium))
        .foregroundStyle(.white.opacity(0.72))
        .lineLimit(1)
        .padding(.horizontal, 8)
        .frame(height: 20)
        .background(Capsule().fill(.white.opacity(0.07)))
        .overlay(Capsule().strokeBorder(.white.opacity(0.08), lineWidth: 1))
        .fixedSize()
    }

    private var deviceSymbol: String {
        switch machine.formFactor {
        case .laptop: return "laptopcomputer"
        case .box: return machine.name.localizedCaseInsensitiveContains("mini") ? "macmini" : "macstudio"
        case .allInOne: return "desktopcomputer"
        case .desktop: return machine.platform == .mac ? "desktopcomputer" : "pc"
        }
    }
}

/// DAEX Cloud's logo (`cloudBrand.tsx`'s `CloudLogo`): a violet-to-rose cloud with one lit window.
@MainActor
enum CloudLogo {
    static let image: NSImage? = {
        let svg = """
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="1 3 30 20" width="30" height="20">
        <defs><linearGradient id="f" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#c4b5fd"/><stop offset="55%" stop-color="#8b5cf6"/><stop offset="100%" stop-color="#db2777"/>
        </linearGradient></defs>
        <path d="M9 21H24A5.5 5.5 0 0 0 24.6 10.03A7.5 7.5 0 0 0 10.4 8.2A6.5 6.5 0 0 0 9 21Z" fill="url(#f)"/>
        <rect x="15" y="12.2" width="4.4" height="4.4" rx="0.9" fill="#ffd27a"/>
        </svg>
        """
        return NSImage(data: Data(svg.utf8))
    }()
}

/// The provider's round avatar, as DAEX draws it everywhere: its mark on a
/// circle of the brand's colour, with a hairline so a dark one still reads on black.
struct AvatarMark: View {
    let item: PeekItem
    private let size: CGFloat = 32

    var body: some View {
        ZStack {
            if let avatar = item.avatar, let image = LogoCache.image(avatar.path, template: avatar.template) {
                Circle().fill(avatar.background.map { Color(hex: $0) } ?? .white.opacity(0.1))
                Image(nsImage: image)
                    .resizable()
                    .renderingMode(avatar.template ? .template : .original)
                    .foregroundStyle(.white)
                    .scaledToFit()
                    .frame(width: size * avatar.scale, height: size * avatar.scale)
            } else {
                Circle().fill(.white.opacity(0.1))
                Image(systemName: fallbackSymbol)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(.white.opacity(0.8))
            }
        }
        .frame(width: size, height: size)
        .clipShape(Circle())
        .overlay(Circle().strokeBorder(.white.opacity(0.14), lineWidth: 1))
    }

    private var fallbackSymbol: String {
        switch item.kind {
        case .summary: return "tray.full.fill"
        case .settled: return "archivebox.fill"
        default: return "sparkle"
        }
    }
}

@MainActor
enum LogoCache {
    private static var images: [String: NSImage] = [:]
    private static var missing: Set<String> = []

    static func image(_ path: String?, template: Bool) -> NSImage? {
        guard let path, !missing.contains(path) else { return nil }
        let key = "\(template ? "t" : "o"):\(path)"
        if let hit = images[key] { return hit }
        guard let image = NSImage(contentsOfFile: path) else {
            missing.insert(path)
            return nil
        }
        image.isTemplate = template
        images[key] = image
        return image
    }
}
