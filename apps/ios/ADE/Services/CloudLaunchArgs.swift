import Foundation

// What a DAEX Cloud start sends with its first message: the launch args
// under the server's size cap (cut to fit, or refused), and the permission
// word and provider fields of the picked mode.

/// The launch args' cap (`CLOUD_LAUNCH_MAX_ARGS_BYTES`), in UTF-8 bytes of their JSON.
let cloudLaunchMaxArgsBytes = 96 * 1024

/// The first message's cap (`CLOUD_LAUNCH_MAX_PROMPT_CHARS`), counted as the
/// server counts it: UTF-16 units.
let cloudLaunchMaxPromptChars = 100_000

/// Why the server would refuse this first message, with its own sentence, or
/// nil. Checked before a start, so nothing is made for a message it refuses.
func cloudLaunchPromptRefusal(_ prompt: String) -> String? {
  prompt.utf16.count > cloudLaunchMaxPromptChars ? "The first message is too long." : nil
}

/// The app's launch args as the server measures them (`JSON.stringify`, UTF-8):
/// Swift's encoder writes `\/` for a slash, which the server's JSON does not.
func cloudLaunchArgsBytes(_ value: RemoteJSONValue) -> Int {
  let encoder = JSONEncoder()
  encoder.outputFormatting = [.withoutEscapingSlashes]
  return (try? encoder.encode(value).count) ?? Int.max
}

/// What ends an issue's text that was cut to fit (`CLOUD_LAUNCH_CUT_MARK`).
let cloudLaunchCutMark = "\n\n[Cut to fit the size limit.]"

/// A start whose own settings alone are over the cap (`CLOUD_LAUNCH_TOO_BIG_MESSAGE`).
let cloudLaunchTooBigMessage = "This chat's settings are too big for \(Brand.cloudName)."

/// A text is never cut shorter than this many UTF-16 units (`CLOUD_LAUNCH_CUT_FLOOR`).
private let cloudLaunchCutFloor = 256

private func cloudCutBody(_ text: String) -> String {
  text.hasSuffix(cloudLaunchCutMark) ? String(text.dropLast(cloudLaunchCutMark.count)) : text
}

/// The longest text inside a value (its body, without an end mark), by UTF-16 units.
private func cloudLongestText(_ value: RemoteJSONValue) -> String? {
  switch value {
  case .string(let text): return cloudCutBody(text)
  case .array(let items): return items.compactMap(cloudLongestText).max { $0.utf16.count < $1.utf16.count }
  case .object(let fields): return fields.values.compactMap(cloudLongestText).max { $0.utf16.count < $1.utf16.count }
  default: return nil
  }
}

/// Cuts the first text whose body is `length` units long to `keep` units and
/// the end mark, never inside a character's UTF-16 pair. True when it cut one.
private func cloudCutText(_ value: inout RemoteJSONValue, length: Int, keep: Int) -> Bool {
  switch value {
  case .string(let text):
    let body = cloudCutBody(text)
    guard body.utf16.count == length else { return false }
    var kept = String.UnicodeScalarView()
    var used = 0
    for scalar in body.unicodeScalars {
      let width = scalar.utf16.count
      if used + width > keep { break }
      kept.append(scalar)
      used += width
    }
    value = .string(String(kept) + cloudLaunchCutMark)
    return true
  case .array(var items):
    for index in items.indices where cloudCutText(&items[index], length: length, keep: keep) {
      value = .array(items)
      return true
    }
    return false
  case .object(var fields):
    for key in fields.keys.sorted() {
      guard var field = fields[key] else { continue }
      if cloudCutText(&field, length: length, keep: keep) {
        fields[key] = field
        value = .object(fields)
        return true
      }
    }
    return false
  default:
    return false
  }
}

/// The desktop's `cloudLaunchAppArgs` order: a. the args as set up; over the
/// cap, b. without the shown text (`displayText: null`, so the chat shows the
/// message itself); c. the issues' long texts cut to fit, longest first, each
/// ending with `cloudLaunchCutMark` (title, id and link stay); d. without the
/// attachments (issues and links). e. The create fields (mode, model, effort,
/// Fast) are never dropped: nil when even they are over, and the start is
/// refused with `cloudLaunchTooBigMessage`.
func cloudLaunchAppArgs(create: [String: RemoteJSONValue], message: [String: RemoteJSONValue]) -> RemoteJSONValue? {
  func args(_ message: [String: RemoteJSONValue]) -> RemoteJSONValue {
    .object([
      "kind": .string("chat"),
      "chat": .object(["create": .object(create), "message": .object(message)]),
    ])
  }
  func fits(_ message: [String: RemoteJSONValue]) -> Bool {
    cloudLaunchArgsBytes(args(message)) <= cloudLaunchMaxArgsBytes
  }
  if fits(message) { return args(message) }

  var lighter = message
  lighter["displayText"] = .null
  if fits(lighter) { return args(lighter) }

  if var issues = lighter["contextAttachments"] {
    let markBytes = cloudLaunchArgsBytes(.string(cloudLaunchCutMark)) - 2
    for _ in 0..<64 {
      let over = cloudLaunchArgsBytes(args(lighter)) - cloudLaunchMaxArgsBytes
      if over <= 0 { break }
      guard let text = cloudLongestText(issues) else { break }
      let longest = text.utf16.count
      guard longest > cloudLaunchCutFloor else { break }
      // The JSON bytes one unit of this text costs (an emoji or a quote costs more than one).
      let perUnit = Double(cloudLaunchArgsBytes(.string(text)) - 2) / Double(longest)
      let cut = Int((Double(over + markBytes) / perUnit).rounded(.up))
      let keep = max(cloudLaunchCutFloor, longest - cut)
      guard cloudCutText(&issues, length: longest, keep: keep) else { break }
      lighter["contextAttachments"] = issues
    }
    if fits(lighter) { return args(lighter) }
  }

  lighter["contextAttachments"] = nil
  lighter["attachments"] = nil
  return fits(lighter) ? args(lighter) : nil
}

/// The words `chat.permissions` takes (`CHAT_PERMISSION_MODES` in launches.ts).
private let cloudLaunchPermissionWords: Set<String> = ["default", "auto", "plan", "edit", "full-auto", "config-toml"]

/// A cloud chat start's permission mode from the composer's access pick
/// (`runtimeMode`), as the desktop's start carries it: `chat.permissions` is
/// the generic word (`create.permissionMode`), and the provider's own fields
/// ride the app's launch args (`launch.chat.create`), which the computer's
/// brain lays under the facts (`launchPayloadOf` in cloudBootLaunch.ts).
/// The generic word stands alone on a computer too old to read the args, so
/// it is the closest one the brain maps back to the same mode.
func cloudLaunchPermissionFields(
  provider: String,
  runtimeMode: String,
  copilotContextTier: String? = nil,
  copilotAutoTier: String? = nil
) -> (permissions: String, create: [String: RemoteJSONValue]) {
  let wire = workRuntimeWireFields(
    provider: provider,
    mode: runtimeMode,
    copilotContextTier: copilotContextTier,
    copilotAutoTier: copilotAutoTier
  )
  var create: [String: RemoteJSONValue] = [:]
  func put(_ key: String, _ value: String?) {
    if let value = value.flatMap({ nonEmptyTrimmed($0) }) { create[key] = .string(value) }
  }
  put("interactionMode", wire.interactionMode)
  put("claudePermissionMode", wire.claudePermissionMode)
  put("codexApprovalPolicy", wire.codexApprovalPolicy)
  put("codexSandbox", wire.codexSandbox)
  put("codexConfigSource", wire.codexConfigSource)
  put("opencodePermissionMode", wire.opencodePermissionMode)
  put("droidPermissionMode", wire.droidPermissionMode)
  put("musePermissionMode", wire.musePermissionMode)
  put("copilotPermissionMode", wire.copilotPermissionMode)
  put("devinPermissionMode", wire.devinPermissionMode)
  put("cursorModeId", wire.cursorModeId)
  put("copilotContextTier", wire.copilotContextTier)
  put("copilotAutoTier", wire.copilotAutoTier)
  // Copilot's word is its level's (the brain reads the same ladder from it).
  let word = wire.permissionWord.flatMap { cloudLaunchPermissionWords.contains($0) ? $0 : nil } ?? "default"
  return (word, create)
}
