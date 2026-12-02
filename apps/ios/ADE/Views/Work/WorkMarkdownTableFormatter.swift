import Foundation

// MARK: - Copying a chat table

// The text halves of a rendered table's Copy menu (`WorkMarkdownTable`): a
// clean GFM table, and space-aligned columns for chat apps (T3 Code #44055).
// Pure string work over the parsed cells, run only on a tap.

/// A column's alignment, from the table's separator row.
enum WorkMarkdownTableAlignment: String, Equatable {
  case none
  case left
  case center
  case right
}

/// One alignment per column from a separator row such as `| :-- | :-: | --: |`.
/// A missing cell is `.none`.
func workMarkdownTableAlignments(separatorRow: String, columnCount: Int) -> [WorkMarkdownTableAlignment] {
  let cells = splitMarkdownTableRow(separatorRow)
  return (0..<max(0, columnCount)).map { column in
    guard column < cells.count else { return .none }
    let cell = cells[column]
    let leading = cell.hasPrefix(":")
    let trailing = cell.count > 1 && cell.hasSuffix(":")
    switch (leading, trailing) {
    case (true, true): return .center
    case (false, true): return .right
    case (true, false): return .left
    default: return .none
    }
  }
}

func workMarkdownBlockIsTable(_ block: WorkMarkdownBlock) -> Bool {
  if case .table = block.kind { return true }
  return false
}

/// A row padded or cut to `columns` cells.
private func workMarkdownTableRow(_ row: [String], columns: Int) -> [String] {
  (0..<columns).map { $0 < row.count ? row[$0] : "" }
}

/// The table as GFM: each column keeps its alignment (`:---`, `:---:`,
/// `---:`) and cells are padded so the source reads as a table too. Cells keep
/// their inline Markdown. Mirrors desktop `serializeTableToMarkdown`.
func workMarkdownTableMarkdown(
  headers: [String],
  rows: [[String]],
  alignments: [WorkMarkdownTableAlignment] = []
) -> String {
  let columns = max(1, headers.count)
  let texts = ([headers] + rows).map { workMarkdownTableRow($0, columns: columns) }
  let widths = (0..<columns).map { column in
    max(3, texts.map { workMonospaceWidth($0[column]) }.max() ?? 3)
  }
  func alignment(_ column: Int) -> WorkMarkdownTableAlignment {
    column < alignments.count ? alignments[column] : .none
  }
  func line(_ cells: [String]) -> String {
    let padded = (0..<columns).map { workPadToWidth(cells[$0], width: widths[$0], alignment: alignment($0)) }
    return "| " + padded.joined(separator: " | ") + " |"
  }
  let rule = (0..<columns).map { column -> String in
    let width = widths[column]
    switch alignment(column) {
    case .none: return String(repeating: "-", count: width)
    case .left: return ":" + String(repeating: "-", count: width - 1)
    case .center: return ":" + String(repeating: "-", count: width - 2) + ":"
    case .right: return String(repeating: "-", count: width - 1) + ":"
    }
  }
  var lines = [line(texts[0]), "| " + rule.joined(separator: " | ") + " |"]
  lines.append(contentsOf: texts.dropFirst().map(line))
  return lines.joined(separator: "\n")
}

/// A cell's text as a reader sees it: inline Markdown (`**bold**`, `` `code` ``,
/// links) reduced to its characters, and runs of white space to one space.
func workMarkdownInlinePlainText(_ markdown: String) -> String {
  let options = AttributedString.MarkdownParsingOptions(
    interpretedSyntax: .inlineOnlyPreservingWhitespace,
    failurePolicy: .returnPartiallyParsedIfPossible
  )
  let plain = (try? AttributedString(markdown: markdown, options: options))
    .map { String($0.characters) } ?? markdown
  return plain
    .split(whereSeparator: { $0.isWhitespace })
    .joined(separator: " ")
}

/// Columns a chat app's monospaced font gives the text. CJK, emoji, flags and
/// keycaps count as two: close enough to East Asian Width for chat fonts, and
/// the same rule as desktop and T3 Code.
func workMonospaceWidth(_ text: String) -> Int {
  text.reduce(0) { $0 + (workIsWideGrapheme($1) ? 2 : 1) }
}

/// CJK, Hangul, full-width forms, emoji, flags and keycaps take two columns.
/// A pictograph that defaults to text (`©`, `®`, `↔`) takes one unless an
/// emoji selector (U+FE0F) asks for the emoji form. Mirrors desktop
/// `WIDE_GRAPHEME` in `tableClipboard.ts`.
private func workIsWideGrapheme(_ character: Character) -> Bool {
  let scalars = Array(character.unicodeScalars)
  for (index, scalar) in scalars.enumerated() {
    let value = scalar.value
    if value < 0x80 { continue }
    // A keycap's combining mark and the regional indicators of a flag.
    if value == 0x20E3 || (value >= 0x1F1E6 && value <= 0x1F1FF) { return true }
    if (0x1100...0x115F).contains(value)
      || (0x2E80...0x303E).contains(value)
      || (0x3041...0xA4CF).contains(value)
      || (0xAC00...0xD7A3).contains(value)
      || (0xF900...0xFAFF).contains(value)
      || (0xFE30...0xFE4F).contains(value)
      || (0xFF00...0xFF60).contains(value)
      || (0xFFE0...0xFFE6).contains(value)
      || (0x20000...0x3FFFD).contains(value) {
      return true
    }
    let properties = scalar.properties
    if properties.isEmojiPresentation { return true }
    if properties.isEmoji, index + 1 < scalars.count, scalars[index + 1].value == 0xFE0F { return true }
  }
  return false
}

private func workPadToWidth(_ text: String, width: Int, alignment: WorkMarkdownTableAlignment) -> String {
  let gap = max(0, width - workMonospaceWidth(text))
  switch alignment {
  case .right:
    return String(repeating: " ", count: gap) + text
  case .center:
    let left = gap / 2
    return String(repeating: " ", count: left) + text + String(repeating: " ", count: gap - left)
  case .left, .none:
    return text + String(repeating: " ", count: gap)
  }
}

/// A fence longer than any backtick run in `text`, at least three.
func workCodeFence(for text: String) -> String {
  var longest = 0
  var run = 0
  for character in text {
    if character == "`" {
      run += 1
      longest = max(longest, run)
    } else {
      run = 0
    }
  }
  return String(repeating: "`", count: max(3, longest + 1))
}

/// Space-aligned columns, header then a dash rule then the rows, columns two
/// spaces apart and aligned the way the separator row says. `fenced` wraps it
/// in a code fence, which WhatsApp and Slack draw monospaced.
func workMarkdownTableAlignedText(
  headers: [String],
  rows: [[String]],
  alignments: [WorkMarkdownTableAlignment] = [],
  fenced: Bool = true
) -> String {
  let columns = max(1, headers.count)
  let texts = ([headers] + rows).map { row in
    workMarkdownTableRow(row, columns: columns).map(workMarkdownInlinePlainText)
  }
  let widths = (0..<columns).map { column in
    max(1, texts.map { workMonospaceWidth($0[column]) }.max() ?? 1)
  }
  func line(_ cells: [String]) -> String {
    let padded = (0..<columns).map { column in
      workPadToWidth(
        cells[column],
        width: widths[column],
        alignment: column < alignments.count ? alignments[column] : .none
      )
    }
    var joined = padded.joined(separator: "  ")
    while joined.last == " " { joined.removeLast() }
    return joined
  }
  var lines = [line(texts[0]), widths.map { String(repeating: "-", count: $0) }.joined(separator: "  ")]
  lines.append(contentsOf: texts.dropFirst().map(line))
  let aligned = lines.joined(separator: "\n")
  guard fenced else { return aligned }
  let fence = workCodeFence(for: aligned)
  return "\(fence)\n\(aligned)\n\(fence)"
}
