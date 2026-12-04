import Foundation

/// A provider's round avatar, drawn the way DAEX draws it everywhere (Lobe's
/// avatar marks): the mark on a circle of the brand's colour.
public struct PeekAvatar: Equatable, Sendable {
    /// The mark (SVG or PNG).
    public var path: String
    /// The circle's colour, `#rrggbb`; none for a mark that brings its own.
    public var background: String?
    /// Draw the mark as a white silhouette.
    public var template: Bool
    /// The mark's share of the circle (Lobe's `AVATAR_ICON_MULTIPLE`).
    public var scale: Double

    public init(path: String, background: String? = nil, template: Bool = false, scale: Double = 1) {
        self.path = path
        self.background = background
        self.template = template
        self.scale = scale
    }
}

/// The computer a chat runs on, as DAEX's machine identity draws it.
public struct PeekMachine: Equatable, Sendable {
    public enum Platform: String, Sendable { case mac, windows, linux, unknown }
    public enum FormFactor: String, Sendable { case laptop, box, allInOne = "all-in-one", desktop }

    public var name: String
    public var platform: Platform
    public var formFactor: FormFactor
    /// The machine's colour, `#rrggbb` (DAEX's `useMachineColor`).
    public var color: String?
    /// A DAEX Cloud computer: the cloud logo, and its OS.
    public var cloud: Bool

    public init(name: String, platform: Platform = .unknown, formFactor: FormFactor = .desktop, color: String? = nil, cloud: Bool = false) {
        self.name = name
        self.platform = platform
        self.formFactor = formFactor
        self.color = color
        self.cloud = cloud
    }
}

/// One chat on the person's desk, as one row of a peek.
public struct PeekItem: Equatable, Identifiable, Sendable {
    public enum Kind: String, Sendable, CaseIterable {
        case needsYou = "needs_you"
        case done
        case failed
        /// DAEX settled chats itself (a lane's PR merged).
        case settled
        /// "While you were away": what landed while the screen was locked or idle.
        case summary
    }

    public var id: String
    public var kind: Kind
    /// The chat's title, or the summary's heading.
    public var title: String
    /// One line of why: "wants to run a command", "checks passing".
    public var detail: String
    public var lane: String?
    /// The lane's colour, `#rrggbb`, as the Lanes tab set it.
    public var laneColor: String?
    /// The turn's diff, drawn as DAEX draws every diff: green +N, red −N.
    public var insertions: Int?
    public var deletions: Int?
    /// The machine the chat runs on; nil for this Mac, which is never named.
    public var machine: PeekMachine?
    public var avatar: PeekAvatar?

    public init(
        id: String,
        kind: Kind,
        title: String,
        detail: String = "",
        lane: String? = nil,
        laneColor: String? = nil,
        insertions: Int? = nil,
        deletions: Int? = nil,
        machine: PeekMachine? = nil,
        avatar: PeekAvatar? = nil
    ) {
        self.id = id
        self.kind = kind
        self.title = title
        self.detail = detail
        self.lane = lane
        self.laneColor = laneColor
        self.insertions = insertions
        self.deletions = deletions
        self.machine = machine
        self.avatar = avatar
    }
}

/// One NDJSON line from DAEX on stdin. DAEX decides what to show; the helper
/// only draws it and reports what the person did.
public enum NotchCommand: Equatable {
    case peek(PeekItem)
    /// Put away whatever peek is up.
    case dismiss
    /// Grow the notch to hold the quick prompt's box (its size in points).
    case composeOpen(width: Double?, height: Double?)
    /// The box grew or shrank (more lines, the "Started" card).
    case composeResize(width: Double?, height: Double)
    /// The quick prompt went away: back into the notch.
    case composeClose
    case settings(peekSeconds: Double?, sound: Bool?)
    case quit

    /// Nil for junk and for commands this build does not know, so a newer
    /// DAEX can add one without wedging an older helper.
    public static func parse(line: String) -> NotchCommand? {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let data = trimmed.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data),
              let d = object as? [String: Any],
              let type = d["type"] as? String
        else { return nil }
        switch type {
        case "peek":
            guard let id = d["id"] as? String, !id.isEmpty,
                  let kind = (d["kind"] as? String).flatMap(PeekItem.Kind.init(rawValue:)),
                  let title = d["title"] as? String
            else { return nil }
            return .peek(PeekItem(
                id: id,
                kind: kind,
                title: title,
                detail: (d["detail"] as? String) ?? "",
                lane: string(d["lane"]),
                laneColor: string(d["laneColor"]),
                insertions: count(d["insertions"]),
                deletions: count(d["deletions"]),
                machine: machine(d["machine"]),
                avatar: avatar(d["avatar"])
            ))
        case "dismiss": return .dismiss
        case "compose-open": return .composeOpen(width: number(d["width"]), height: number(d["height"]))
        case "compose-resize":
            guard let h = number(d["height"]) else { return nil }
            return .composeResize(width: number(d["width"]), height: h)
        case "compose-close": return .composeClose
        case "settings": return .settings(peekSeconds: number(d["peekSeconds"]), sound: d["sound"] as? Bool)
        case "quit": return .quit
        default: return nil
        }
    }

    private static func string(_ value: Any?) -> String? {
        guard let s = value as? String, !s.isEmpty else { return nil }
        return s
    }

    private static func number(_ value: Any?) -> Double? {
        guard let n = (value as? NSNumber)?.doubleValue, n.isFinite else { return nil }
        return n
    }

    private static func count(_ value: Any?) -> Int? {
        guard let n = number(value), n >= 0 else { return nil }
        return Int(n)
    }

    private static func machine(_ value: Any?) -> PeekMachine? {
        guard let d = value as? [String: Any], let name = string(d["name"]) else { return nil }
        return PeekMachine(
            name: name,
            platform: string(d["platform"]).flatMap(PeekMachine.Platform.init(rawValue:)) ?? .unknown,
            formFactor: string(d["formFactor"]).flatMap(PeekMachine.FormFactor.init(rawValue:)) ?? .desktop,
            color: string(d["color"]),
            cloud: (d["cloud"] as? Bool) ?? false
        )
    }

    private static func avatar(_ value: Any?) -> PeekAvatar? {
        guard let d = value as? [String: Any], let path = string(d["path"]) else { return nil }
        return PeekAvatar(
            path: path,
            background: string(d["background"]),
            template: (d["template"] as? Bool) ?? false,
            scale: min(max(number(d["scale"]) ?? 1, 0.2), 1)
        )
    }
}

/// One NDJSON line from the helper to DAEX.
public enum NotchEvent: Equatable {
    /// Started; `notch` is nil when no screen has one (DAEX keeps its banners then).
    case ready(notch: NotchMetrics?)
    /// The notched screen came or went (lid closed, display unplugged).
    case screen(notch: NotchMetrics?)
    /// The person clicked a row: open this chat in DAEX.
    case open(id: String)
    /// The text of these peeks is on screen.
    case shown(ids: [String])
    /// A peek went away unopened: `timeout`, `swipe`, `dismiss` or `compose`.
    case dismissed(ids: [String], reason: String)
    /// A peek that could not be shown (`no-notch`, or `quiet`: a Focus is on or
    /// the screen is shared); DAEX posts its banner instead.
    case dropped(id: String, reason: String)

    public var payload: [String: Any] {
        switch self {
        case .ready(let notch): return ["type": "ready", "notch": notch?.payload ?? NSNull()]
        case .screen(let notch): return ["type": "screen", "notch": notch?.payload ?? NSNull()]
        case .open(let id): return ["type": "open", "id": id]
        case .shown(let ids): return ["type": "shown", "ids": ids]
        case .dismissed(let ids, let reason): return ["type": "dismissed", "ids": ids, "reason": reason]
        case .dropped(let id, let reason): return ["type": "dropped", "id": id, "reason": reason]
        }
    }

    public var line: String {
        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys]),
              let text = String(data: data, encoding: .utf8)
        else { return "{\"type\":\"error\"}" }
        return text
    }
}
