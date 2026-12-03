import Foundation

// Branch name patterns: a mirror of `apps/desktop/src/shared/laneBranchName.ts`,
// so the phone's New lane sheet and Settings preview and check a pattern the
// same way the machine names the branch.

/// The pattern a project starts with (`DEFAULT_LANE_BRANCH_PATTERN`).
let defaultLaneBranchPattern = "daex/{slug}"
/// Longest saved pattern (`LANE_BRANCH_PATTERN_MAX_CHARS`).
let laneBranchPatternMaxChars = 120
/// Most custom variables one pattern may use (`LANE_BRANCH_MAX_CUSTOM_VARS`).
let laneBranchMaxCustomVars = 8
/// Longest value one custom variable adds (`LANE_BRANCH_VAR_VALUE_MAX_CHARS`).
let laneBranchVarValueMaxChars = 40
/// Longest rendered branch name (`LANE_BRANCH_NAME_MAX_CHARS`).
let laneBranchNameMaxChars = 100

/// True when the project's pattern has custom variables: then it is the
/// project's naming rule and wins over a Linear issue's own branch name.
func laneBranchPatternHasCustomVars(_ pattern: String?) -> Bool {
  !extractCustomBranchVars(pattern ?? "").isEmpty
}

/// One piece of a branch pattern: fixed text, `{slug}`, `{user}`, or a custom `{name}`.
enum LaneBranchPatternPart: Equatable {
  case text(String)
  case slug
  case user
  case variable(String)
}

/// `[a-z][a-z0-9_-]*`: the shape of every `{token}` name.
private func isLaneBranchVarName(_ name: String) -> Bool {
  guard let first = name.unicodeScalars.first, ("a"..."z").contains(first) else { return false }
  return name.unicodeScalars.allSatisfy { ("a"..."z").contains($0) || ("0"..."9").contains($0) || $0 == "_" || $0 == "-" }
}

/// The pattern split into text and `{tokens}`, or nil when a brace or a name is malformed.
func parseLaneBranchPattern(_ pattern: String) -> [LaneBranchPatternPart]? {
  var parts: [LaneBranchPatternPart] = []
  var rest = Substring(pattern)
  while !rest.isEmpty {
    let open = rest.firstIndex(of: "{")
    let close = rest.firstIndex(of: "}")
    guard let open else {
      if close != nil { return nil }
      parts.append(.text(String(rest)))
      break
    }
    if let close, close < open { return nil }
    if open > rest.startIndex { parts.append(.text(String(rest[rest.startIndex..<open]))) }
    guard let close else { return nil }
    let name = String(rest[rest.index(after: open)..<close])
    guard isLaneBranchVarName(name) else { return nil }
    parts.append(name == "slug" ? .slug : name == "user" ? .user : .variable(name))
    rest = rest[rest.index(after: close)...]
  }
  return parts
}

/// The custom variables a pattern uses, in order, once each (never `slug` or `user`).
func extractCustomBranchVars(_ pattern: String) -> [String] {
  var names: [String] = []
  for part in parseLaneBranchPattern(pattern.trimmingCharacters(in: .whitespaces)) ?? [] {
    if case .variable(let name) = part, !names.contains(name) { names.append(name) }
  }
  return names
}

/// Only `{user}` before a final `{slug}`: its prefix names every branch, and
/// the host's `branchPrefix` says it all.
func isSimpleLaneBranchPattern(_ pattern: String) -> Bool {
  guard let parts = parseLaneBranchPattern(pattern.trimmingCharacters(in: .whitespaces)) else { return false }
  return parts.last == .slug
    && parts.filter({ $0 == .slug }).count == 1
    && !parts.contains(where: { if case .variable = $0 { return true } else { return false } })
}

/// The only characters a pattern's fixed text may hold: what git takes and a
/// shell never reads as syntax (no `$`, backtick, `;`, quotes or spaces).
private let laneBranchPatternTextAllowed = CharacterSet(
  charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._/@+#_-"
)

/// The characters of a pattern's fixed text outside `laneBranchPatternTextAllowed`, once each, in order.
private func laneBranchPatternUnsupportedCharacters(_ parts: [LaneBranchPatternPart]) -> [Character] {
  var bad: [Character] = []
  for part in parts {
    guard case .text(let text) = part else { continue }
    for character in text where !character.unicodeScalars.allSatisfy({ laneBranchPatternTextAllowed.contains($0) }) {
      if !bad.contains(character) { bad.append(character) }
    }
  }
  return bad
}

/// Fixed pattern text git and every OS take as part of a branch name, with no
/// shell syntax (`laneBranchPatternProblem` on the desktop).
func laneBranchPatternTextIsClean(_ text: String) -> Bool {
  if !text.unicodeScalars.allSatisfy({ laneBranchPatternTextAllowed.contains($0) }) { return false }
  let refused = CharacterSet(charactersIn: "\\~^:?*[]<>\"| \t\n").union(.controlCharacters)
  if text.unicodeScalars.contains(where: { refused.contains($0) }) { return false }
  if text.contains("..") || text.contains("@{") || text.contains("//") { return false }
  if text.hasPrefix("/") || text.hasPrefix("-") || text.hasPrefix(".") { return false }
  if text.hasSuffix("/") || text.hasSuffix(".") || text.hasSuffix(".lock") { return false }
  return !text.split(separator: "/").contains { $0.hasPrefix(".") || $0.hasSuffix(".lock") }
}

/// Why a branch name pattern can't be saved, or nil (`laneBranchPatternProblem`
/// on the desktop). The machine also refuses a prefix that clashes with a branch.
func laneBranchPatternProblem(_ pattern: String) -> String? {
  let trimmed = pattern.trimmingCharacters(in: .whitespaces)
  if trimmed.isEmpty { return "Enter a pattern with {slug}, the lane name." }
  guard trimmed.count <= laneBranchPatternMaxChars else { return "Keep the pattern under \(laneBranchPatternMaxChars) characters." }
  guard let parts = parseLaneBranchPattern(trimmed) else {
    return "Write each variable as {name}: lower-case letters, digits, - and _, starting with a letter."
  }
  let unsupported = laneBranchPatternUnsupportedCharacters(parts)
  if !unsupported.isEmpty {
    let list = unsupported.map { $0.isWhitespace ? "a space" : "\"\($0)\"" }.joined(separator: ", ")
    return "The pattern has unsupported characters (\(list)). Outside {variables}, use only letters, digits and . _ - / @ + #."
  }
  let slugs = parts.filter { $0 == .slug }.count
  if slugs == 0 { return "Put {slug}, the lane name, in the pattern." }
  if slugs > 1 { return "Use {slug} only once in the pattern." }
  if extractCustomBranchVars(trimmed).count > laneBranchMaxCustomVars {
    return "Use at most \(laneBranchMaxCustomVars) variables in the pattern."
  }
  let sample = parts.map { part -> String in
    switch part {
    case .text(let text): return text
    case .slug: return "x"
    case .user: return "user"
    case .variable: return "v"
    }
  }.joined()
  return laneBranchPatternTextIsClean(sample) ? nil : "The pattern has characters a branch name can't contain."
}

/// One variable's value as it goes into a branch name: lower case, `[a-z0-9._-]`,
/// at most `laneBranchVarValueMaxChars` characters (`sanitizeBranchVarValue` on the desktop).
func sanitizeBranchVarValue(_ value: String?) -> String {
  let folded = (value ?? "").folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil).lowercased()
  var out = ""
  var pendingDash = false
  for scalar in folded.trimmingCharacters(in: .whitespacesAndNewlines).unicodeScalars {
    let keep = ("a"..."z").contains(scalar) || ("0"..."9").contains(scalar) || scalar == "." || scalar == "_" || scalar == "-"
    if keep {
      if pendingDash { out.append("-") }
      pendingDash = false
      out.unicodeScalars.append(scalar)
    } else {
      pendingDash = true
    }
  }
  while out.contains("..") { out = out.replacingOccurrences(of: "..", with: "-") }
  while out.contains("--") { out = out.replacingOccurrences(of: "--", with: "-") }
  let ends = CharacterSet(charactersIn: ".-")
  out = out.trimmingCharacters(in: ends)
  if out.hasSuffix(".lock") { out = String(out.dropLast(5)).trimmingCharacters(in: ends) }
  return String(out.prefix(laneBranchVarValueMaxChars)).trimmingCharacters(in: ends)
}

/// The value a variable takes from the person: sanitized, and empty when it is
/// not one of the variable's allowed values.
func acceptBranchVarValue(_ config: LaneBranchVarConfig?, _ raw: String?) -> String {
  let value = sanitizeBranchVarValue(raw)
  guard !value.isEmpty else { return "" }
  let allowed = config?.allowedValues ?? []
  return allowed.isEmpty || allowed.contains(where: { sanitizeBranchVarValue($0) == value }) ? value : ""
}

/// Every custom variable's value with no AI: a typed value, else the config's
/// default (fixed, manual, and agent and issue until something fills them).
func resolveLaneBranchVarValues(
  pattern: String,
  vars: [String: LaneBranchVarConfig]?,
  typed: [String: String]
) -> [String: String] {
  var values: [String: String] = [:]
  for name in extractCustomBranchVars(pattern) {
    let config = vars?[name]
    let value = acceptBranchVarValue(config, typed[name]).nonEmpty ?? acceptBranchVarValue(config, config?.defaultValue)
    if !value.isEmpty { values[name] = value }
  }
  return values
}

private let laneBranchSeparators = CharacterSet(charactersIn: "-_./")

/// The pattern rendered, an empty variable taking one separator next to it with it.
private func renderLaneBranchParts(
  _ parts: [LaneBranchPatternPart],
  slug: String,
  userSlug: String,
  values: [String: String]
) -> String {
  var out = ""
  var collapse = false
  for part in parts {
    var text: String
    switch part {
    case .text(let value): text = value
    case .slug: text = slug
    case .user: text = userSlug
    case .variable(let name):
      text = values[name] ?? ""
      if text.isEmpty {
        collapse = true
        continue
      }
    }
    if collapse, case .text = part {
      let lead = String(text.unicodeScalars.prefix { laneBranchSeparators.contains($0) })
      let trailCount = out.unicodeScalars.reversed().prefix { laneBranchSeparators.contains($0) }.count
      let trail = String(out.unicodeScalars.suffix(trailCount))
      if !lead.isEmpty && out.isEmpty {
        text = String(text.dropFirst(lead.count))
      } else if !lead.isEmpty && !trail.isEmpty {
        // `/` is a folder and outranks `_` or `-`.
        let keep = trail.contains("/") || lead.contains("/") ? "/" : trail
        out = String(out.dropLast(trail.count)) + keep
        text = String(text.dropFirst(lead.count))
      }
    }
    collapse = false
    out += text
  }
  if collapse {
    while let last = out.unicodeScalars.last, laneBranchSeparators.contains(last) { out.unicodeScalars.removeLast() }
  }
  while out.hasPrefix("/") { out.removeFirst() }
  return out
}

/// A new lane's branch from the project's pattern (`renderBranchPattern` on the
/// desktop): the lane name as `{slug}`, the variables' values, the fallback.
func renderLaneBranchPattern(
  _ pattern: String,
  laneName: String,
  user: String?,
  values: [String: String],
  fallback: LaneBranchFallbackConfig? = nil
) -> String {
  let slug = laneBranchSlug(laneName).nonEmpty ?? "lane"
  let userSlug = laneBranchSlug(user ?? "").nonEmpty ?? "user"
  let trimmed = pattern.trimmingCharacters(in: .whitespaces)
  let usable = laneBranchPatternProblem(trimmed) == nil ? trimmed : defaultLaneBranchPattern
  let missing = extractCustomBranchVars(usable).contains { (values[$0] ?? "").isEmpty }
  var source = usable
  if missing, fallback?.mode == "fallback-pattern" {
    let fallbackPattern = fallback?.fallbackPattern?.trimmingCharacters(in: .whitespaces) ?? ""
    source = !fallbackPattern.isEmpty && laneBranchPatternProblem(fallbackPattern) == nil ? fallbackPattern : defaultLaneBranchPattern
  }
  let rendered = renderLaneBranchParts(parseLaneBranchPattern(source) ?? [], slug: slug, userSlug: userSlug, values: values)
  return String(rendered.prefix(laneBranchNameMaxChars)).trimmingCharacters(in: laneBranchSeparators.union(.whitespaces))
}

/// "daex/fix-login-bug": the branch a pattern gives a sample lane name, with a
/// believable value for each custom variable.
func laneBranchPatternExample(_ pattern: String, user: String?, vars: [String: LaneBranchVarConfig]? = nil) -> String {
  var values = resolveLaneBranchVarValues(pattern: pattern, vars: vars, typed: [:])
  for name in extractCustomBranchVars(pattern) where values[name] == nil {
    values[name] = sanitizeBranchVarValue(vars?[name]?.allowedValues?.first).nonEmpty
      ?? (name.contains("version") || name.contains("release") ? "v1.6.0" : name.contains("issue") ? "eng-123" : name)
  }
  return renderLaneBranchPattern(pattern, laneName: "Fix login bug", user: user, values: values)
}

private extension String {
  /// Nil for an empty string, for `??` chains.
  var nonEmpty: String? { isEmpty ? nil : self }
}
