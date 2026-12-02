import SwiftUI

// MARK: - Approval text as it will run

// A screen draws some characters as nothing, as a blank box, or reorders the
// text beside them: a carriage return, an escape, a direction override, a
// zero-width joiner. An approval card that draws them raw shows a command that
// is not the one the agent will run. This file names each such character in
// place (`\r`, `\b`, `\e`, `U+202E`) so the card can tint it.
//
// The Swift copy of desktop `apps/desktop/src/shared/approvalText.ts` (ported
// from T3 Code #43049). Change both together. Callers mask secrets first
// (`workRedactCommandLine`), then split the masked text here, so a secret stays
// hidden and a hidden character in the masked text is still named.
//
// Lengths and offsets are UTF-16 units, like the desktop copy, so both cut a
// long text at the same places.

/// A piece of approval text. `named` is set when `text` names characters a
/// screen would not draw (`\r\rU+200D`).
struct WorkApprovalTextPart: Equatable {
  let text: String
  var named: Bool = false
}

struct WorkApprovalTextLimit: Equatable {
  /// UTF-16 units a card shows at most, its beginning and its end together.
  var length: Int
  /// Runs of named characters shown at most in the beginning.
  var namedRuns: Int
  /// UTF-16 units of the end shown at most when the text is cut.
  var tailLength: Int
  /// Runs of named characters shown at most in the end.
  var tailNamedRuns: Int

  /// The cards' limit (desktop `APPROVAL_TEXT_LIMIT`).
  static let standard = WorkApprovalTextLimit(
    length: 100_000,
    namedRuns: 2_000,
    tailLength: 4_000,
    tailNamedRuns: 200
  )

  /// One short line (the pinned strip): its beginning only.
  static let inline = WorkApprovalTextLimit(length: 400, namedRuns: 40, tailLength: 0, tailNamedRuns: 0)
}

struct WorkApprovalTextScan: Equatable {
  /// The text, or its shown beginning when it is cut.
  let parts: [WorkApprovalTextPart]
  /// The shown end of a cut text. Empty when the text is not cut.
  let tail: [WorkApprovalTextPart]
  /// UTF-16 units of the text that `parts` covers.
  let shownLength: Int
  /// UTF-16 units between the beginning and the end that no part covers.
  let hiddenLength: Int
  /// UTF-16 units of the whole text.
  let length: Int

  var isCut: Bool { hiddenLength > 0 }
}

private enum WorkApprovalScalar {
  static let joiner: UInt32 = 0x200D
  static let textSelector: UInt32 = 0xFE0E
  static let emojiSelector: UInt32 = 0xFE0F
  static let keycap: UInt32 = 0x20E3

  /// C0 controls but a line feed and a tab, DEL, C1 controls, line and
  /// paragraph separators, format characters (`Cf`, the direction overrides)
  /// and default-ignorable code points.
  static func isUndrawn(_ scalar: Unicode.Scalar) -> Bool {
    let value = scalar.value
    if value <= 0x08 || (value >= 0x0B && value <= 0x1F) || (value >= 0x7F && value <= 0x9F) {
      return true
    }
    // Printable ASCII, a tab and a line feed: the common case, no table read.
    if value < 0xA0 { return false }
    let properties = scalar.properties
    switch properties.generalCategory {
    case .lineSeparator, .paragraphSeparator, .format:
      return true
    default:
      return properties.isDefaultIgnorableCodePoint
    }
  }

  static func isSkinTone(_ scalar: Unicode.Scalar?) -> Bool {
    guard let value = scalar?.value else { return false }
    return value >= 0x1F3FB && value <= 0x1F3FF
  }

  /// A digit, `#` or `*`.
  static func isKeycapBase(_ scalar: Unicode.Scalar?) -> Bool {
    guard let value = scalar?.value else { return false }
    return (value >= 0x30 && value <= 0x39) || value == 0x23 || value == 0x2A
  }

  /// An emoji that is not a skin tone (which only colours the emoji before
  /// it). Desktop tests `Extended_Pictographic` and `Emoji` together; Swift
  /// exposes only `Emoji`, and the two differ only by the emoji components:
  /// the keycap bases, the regional indicators and the skin tones. A code
  /// point the pictographic range reserves for a future emoji is not `Emoji`,
  /// so it is no picture here either.
  static func isPicture(_ scalar: Unicode.Scalar?) -> Bool {
    guard let scalar else { return false }
    let value = scalar.value
    if isSkinTone(scalar) || isKeycapBase(scalar) { return false }
    if value >= 0x1F1E6 && value <= 0x1F1FF { return false }
    return scalar.properties.isEmoji
  }

  /// Whether an undrawn `scalar` is part of an emoji: a joiner directly
  /// between two emoji, or a presentation selector directly after an emoji or
  /// in a keycap. Reads at most two scalars before it and one after it.
  static func isInsideEmoji(
    _ scalar: Unicode.Scalar,
    before: Unicode.Scalar?,
    base: Unicode.Scalar?,
    after: Unicode.Scalar?
  ) -> Bool {
    let value = scalar.value
    guard value == joiner || value == emojiSelector || value == textSelector else { return false }
    if value != joiner {
      return isPicture(before)
        || (value == emojiSelector && isKeycapBase(before) && after?.value == keycap)
    }
    guard isPicture(after) else { return false }
    if isPicture(before) { return true }
    // The emoji before the joiner may end in its emoji selector or its skin tone.
    if before?.value == emojiSelector { return isPicture(base) }
    return isSkinTone(before) && base?.properties.isEmojiModifierBase == true
  }

  static func name(_ scalar: Unicode.Scalar) -> String {
    switch scalar.value {
    case 0x0D: return "\\r"
    case 0x08: return "\\b"
    case 0x1B: return "\\e"
    default:
      let hex = String(scalar.value, radix: 16, uppercase: true)
      return "U+" + String(repeating: "0", count: max(0, 4 - hex.count)) + hex
    }
  }
}

/// True when the text holds a character a screen would not draw, outside an
/// emoji. For compact rows that cannot show the named text: they show a mark
/// instead. Stops at the first such character.
func workHasHiddenApprovalChars(_ text: String?) -> Bool {
  guard let text, !text.isEmpty else { return false }
  let view = text.unicodeScalars
  var before: Unicode.Scalar?
  var base: Unicode.Scalar?
  var index = view.startIndex
  while index != view.endIndex {
    let scalar = view[index]
    let next = view.index(after: index)
    if WorkApprovalScalar.isUndrawn(scalar) {
      let after = next == view.endIndex ? nil : view[next]
      if !WorkApprovalScalar.isInsideEmoji(scalar, before: before, base: base, after: after) {
        return true
      }
    }
    base = before
    before = scalar
    index = next
  }
  return false
}

private struct WorkApprovalRawScan {
  var parts: [WorkApprovalTextPart]
  /// Where part `i` begins in the scanned text, in UTF-16 units.
  var starts: [Int]
  /// Where the parts end, in UTF-16 units.
  var stop: Int
}

/// `shown` in parts, each undrawn character replaced by its name, up to
/// `namedRuns` runs. One pass; the work per scalar does not depend on what
/// surrounds it. The emoji check sees only `shown`, so a joiner a cut parts
/// from its emoji is named on the side it stays on.
private func workScanApprovalText(_ shown: Substring.UnicodeScalarView, namedRuns: Int) -> WorkApprovalRawScan {
  let scalars = Array(shown)
  var parts: [WorkApprovalTextPart] = []
  var starts: [Int] = []
  var offset = 0
  var end = 0
  var endScalar = 0
  var names = ""
  var namesStart = 0
  var runs = 0
  var stop: Int?
  var stopScalar = scalars.count

  func slice(_ from: Int, _ to: Int) -> String {
    String(String.UnicodeScalarView(scalars[from..<to]))
  }

  for index in scalars.indices {
    let scalar = scalars[index]
    let width = UTF16.width(scalar)
    defer { offset += width }
    guard WorkApprovalScalar.isUndrawn(scalar),
          !WorkApprovalScalar.isInsideEmoji(
            scalar,
            before: index > 0 ? scalars[index - 1] : nil,
            base: index > 1 ? scalars[index - 2] : nil,
            after: index + 1 < scalars.count ? scalars[index + 1] : nil
          )
    else { continue }
    if offset > end || names.isEmpty {
      if runs == namedRuns {
        stop = offset
        stopScalar = index
        break
      }
      if !names.isEmpty {
        parts.append(WorkApprovalTextPart(text: names, named: true))
        starts.append(namesStart)
      }
      if offset > end {
        parts.append(WorkApprovalTextPart(text: slice(endScalar, index)))
        starts.append(end)
      }
      names = ""
      namesStart = offset
      runs += 1
    }
    names += WorkApprovalScalar.name(scalar)
    end = offset + width
    endScalar = index + 1
  }
  let stopOffset = stop ?? offset
  if !names.isEmpty {
    parts.append(WorkApprovalTextPart(text: names, named: true))
    starts.append(namesStart)
  }
  if end < stopOffset {
    parts.append(WorkApprovalTextPart(text: slice(endScalar, stopScalar)))
    starts.append(end)
  }
  return WorkApprovalRawScan(parts: parts, starts: starts, stop: stopOffset)
}

/// Approval text in parts, each character a screen would not draw replaced by
/// its name. Text that passes `limit` is cut in the middle: `parts` is its
/// beginning and `tail` its end, so what the text ends with is always shown.
/// Only the shown text is read, and a cut never falls inside a code point.
func workApprovalTextParts(
  _ text: String,
  limit: WorkApprovalTextLimit = .standard
) -> WorkApprovalTextScan {
  let utf16 = text.utf16
  let length = utf16.count
  let tailLength = max(0, min(limit.tailLength, limit.length))

  func unit(_ offset: Int) -> UInt16 {
    utf16[utf16.index(utf16.startIndex, offsetBy: offset)]
  }
  /// Whether `offset` is between the two halves of one code point.
  func splitsCodePoint(_ offset: Int) -> Bool {
    offset > 0 && offset < length
      && UTF16.isTrailSurrogate(unit(offset))
      && UTF16.isLeadSurrogate(unit(offset - 1))
  }
  func scalars(from: Int, to: Int) -> Substring.UnicodeScalarView {
    let lower = String.Index(utf16Offset: from, in: text)
    let upper = String.Index(utf16Offset: to, in: text)
    return text.unicodeScalars[lower..<upper]
  }

  var headEnd = length > limit.length ? max(0, limit.length - tailLength) : length
  if splitsCodePoint(headEnd) { headEnd -= 1 }
  let head = workScanApprovalText(scalars(from: 0, to: headEnd), namedRuns: limit.namedRuns)
  if head.stop == length {
    return WorkApprovalTextScan(parts: head.parts, tail: [], shownLength: length, hiddenLength: 0, length: length)
  }

  var tailStart = max(head.stop, length - tailLength)
  if splitsCodePoint(tailStart) { tailStart += 1 }
  let end = workScanApprovalText(scalars(from: tailStart, to: length), namedRuns: .max)
  // Past its runs the end keeps the last of them: it starts after the run before those.
  var first = 0
  var runs = 0
  for index in stride(from: end.parts.count - 1, through: 0, by: -1) where end.parts[index].named {
    if runs == limit.tailNamedRuns {
      first = index + 1
      break
    }
    runs += 1
  }
  let tail = first == 0 ? end.parts : Array(end.parts[first...])
  tailStart += first < end.starts.count ? end.starts[first] : end.stop

  // The end begins where the beginning stopped: nothing is hidden, so the text is not cut.
  if tailStart == head.stop {
    return WorkApprovalTextScan(
      parts: head.parts + tail,
      tail: [],
      shownLength: length,
      hiddenLength: 0,
      length: length
    )
  }
  return WorkApprovalTextScan(
    parts: head.parts,
    tail: tail,
    shownLength: head.stop,
    hiddenLength: tailStart - head.stop,
    length: length
  )
}

/// The note between a cut text's beginning and end.
func workApprovalOmissionNotice(_ hiddenLength: Int) -> String {
  let count = hiddenLength.formatted(.number)
  return hiddenLength == 1
    ? "… 1 character in the middle is not shown. The text ends with:"
    : "… \(count) characters in the middle are not shown. The text ends with:"
}

/// The parts as one string with every undrawn character named: for VoiceOver
/// and for a one-line row that cannot tint.
func workApprovalNamedText(_ text: String, limit: WorkApprovalTextLimit = .inline) -> String {
  workApprovalTextParts(text, limit: limit).parts.map(\.text).joined()
}

/// Parts as one attributed run, named runs in the warning tone.
func workApprovalAttributedString(_ parts: [WorkApprovalTextPart]) -> AttributedString {
  var out = AttributedString()
  for part in parts {
    var run = AttributedString(part.text)
    if part.named {
      run.foregroundColor = ADEKitTone.warn.color
      run.backgroundColor = ADEKitTone.warn.color.opacity(0.16)
    }
    out.append(run)
  }
  return out
}

/// Approval text drawn the way it will run: undrawn characters named and
/// tinted, and a text too long to show whole drawn as its beginning, a note
/// with how much is left out, and its end.
struct WorkApprovalTextView: View {
  let text: String
  var font: Font = .system(.footnote, design: .monospaced)
  var foreground: Color = ADEColor.textPrimary

  var body: some View {
    let scan = workApprovalTextParts(text)
    VStack(alignment: .leading, spacing: 8) {
      Text(workApprovalAttributedString(scan.parts))
        .font(font)
        .foregroundStyle(foreground)
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
      if scan.isCut {
        Text(workApprovalOmissionNotice(scan.hiddenLength))
          .font(.caption)
          .foregroundStyle(ADEColor.textSecondary)
          .frame(maxWidth: .infinity, alignment: .leading)
        Text(workApprovalAttributedString(scan.tail))
          .font(font)
          .foregroundStyle(foreground)
          .frame(maxWidth: .infinity, alignment: .leading)
          .textSelection(.enabled)
      }
    }
  }
}

/// The compact mark for a row too small to name each character.
struct WorkApprovalHiddenCharsMark: View {
  var size: CGFloat = 10

  var body: some View {
    Image(systemName: "exclamationmark.triangle.fill")
      .font(.system(size: size, weight: .semibold))
      .foregroundStyle(ADEKitTone.warn.color)
      .accessibilityLabel("Contains characters a screen would not draw. Open the details to see them named.")
  }
}
