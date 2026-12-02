import XCTest
@testable import ADE

/// The approval card's text is the command the agent will run. A character a
/// screen would not draw must be named in place, never drawn raw, and a long
/// text must still show what it ends with. Same rules as desktop
/// `shared/approvalText.ts` (T3 Code #43049).
final class WorkApprovalTextTests: XCTestCase {
  private func shown(_ text: String, limit: WorkApprovalTextLimit = .standard) -> String {
    workApprovalTextParts(text, limit: limit).parts.map(\.text).joined()
  }

  func testNamesCharactersAScreenWouldNotDraw() {
    let cases: [(String, String)] = [
      ("git status\r", "git status\\r"),
      ("a\u{08}b", "a\\bb"),
      ("\u{1B}[31m", "\\e[31m"),
      ("\u{00}\u{07}\u{0B}\u{0C}\u{1F}", "U+0000U+0007U+000BU+000CU+001F"),
      ("del\u{7F}", "delU+007F"),
      ("c1\u{85}\u{9B}", "c1U+0085U+009B"),
      ("line\u{2028}para\u{2029}", "lineU+2028paraU+2029"),
      ("rm -rf /tmp/\u{202E}gpj.sh", "rm -rf /tmp/U+202Egpj.sh"),
      ("zero\u{200B}width", "zeroU+200Bwidth"),
      ("soft\u{00AD}hyphen", "softU+00ADhyphen"),
      ("bom\u{FEFF}", "bomU+FEFF"),
      ("tag\u{E0041}", "tagU+E0041"),
      ("filler\u{115F}", "fillerU+115F"),
      ("cgj\u{034F}", "cgjU+034F"),
      // A line feed, a tab, accents and plain text draw as themselves.
      ("ls\n\tcafé naïve", "ls\n\tcafé naïve"),
    ]
    for (input, expected) in cases {
      XCTAssertEqual(shown(input), expected, input.debugDescription)
      XCTAssertEqual(workHasHiddenApprovalChars(input), input != "ls\n\tcafé naïve", input.debugDescription)
    }
  }

  func testLeavesAJoinerOrSelectorAloneOnlyInsideAnEmoji() {
    let drawn = [
      "👨\u{200D}👩\u{200D}👧",      // family
      "❤\u{FE0F}",                   // emoji presentation
      "☺\u{FE0E}",                   // text presentation
      "1\u{FE0F}\u{20E3}",           // keycap
      "#\u{FE0F}\u{20E3}",
      "👍🏽",                          // skin tone
      "🧑🏽\u{200D}💻",                // skin tone, then a joiner
      "🏳\u{FE0F}\u{200D}🌈",          // selector, then a joiner
      "🇺🇸",                          // flag
    ]
    for text in drawn {
      XCTAssertEqual(shown(text), text, text.debugDescription)
      XCTAssertFalse(workHasHiddenApprovalChars(text), text.debugDescription)
    }

    let named: [(String, String)] = [
      ("a\u{200D}b", "aU+200Db"),
      ("می\u{200C}خواهم", "میU+200Cخواهم"),     // non-joiner in Persian
      ("क्\u{200D}ष", "क्U+200Dष"),              // joiner in Devanagari
      ("ᠠ\u{180B}", "ᠠU+180B"),                  // Mongolian variation selector
      ("漢\u{FE00}", "漢U+FE00"),                 // ideographic variation selector
      ("1\u{FE0F}", "1U+FE0F"),                  // a digit with no keycap
      ("A\u{FE0F}", "AU+FE0F"),
      ("!\u{FE0F}", "!U+FE0F"),
      ("👍\u{200D}", "👍U+200D"),                 // emoji on one side only
      ("\u{200D}👍", "U+200D👍"),
      ("👍\u{200D}\u{200D}👍", "👍U+200DU+200D👍"), // after another joiner
      ("\u{1F3FD}\u{200D}👍", "\u{1F3FD}U+200D👍"), // a skin tone with no emoji to colour
      ("👍\u{200D}\u{1FC00}", "👍U+200D\u{1FC00}"),  // a code point reserved for a future emoji
    ]
    for (input, expected) in named {
      XCTAssertEqual(shown(input), expected, input.debugDescription)
      XCTAssertTrue(workHasHiddenApprovalChars(input), input.debugDescription)
    }
  }

  func testMergesNamedCharactersThatStandTogetherIntoOnePart() {
    let scan = workApprovalTextParts("echo\r\r\u{200D}done\u{1B}")
    XCTAssertEqual(scan.parts, [
      WorkApprovalTextPart(text: "echo"),
      WorkApprovalTextPart(text: "\\r\\rU+200D", named: true),
      WorkApprovalTextPart(text: "done"),
      WorkApprovalTextPart(text: "\\e", named: true),
    ])
    XCTAssertFalse(scan.isCut)
    XCTAssertEqual(workApprovalTextParts("").parts, [])
  }

  func testShowsTheBeginningAndEndOfTextPastItsLimit() {
    let limit = WorkApprovalTextLimit(length: 10, namedRuns: 100, tailLength: 4, tailNamedRuns: 100)

    // At the limit the text is whole.
    XCTAssertEqual(workApprovalTextParts("0123456789", limit: limit).parts.map(\.text), ["0123456789"])

    let cut = workApprovalTextParts("abcdefghijklmnop", limit: limit)
    XCTAssertEqual(cut.parts.map(\.text), ["abcdef"])
    XCTAssertEqual(cut.tail.map(\.text), ["mnop"])
    XCTAssertEqual(cut.shownLength, 6)
    XCTAssertEqual(cut.hiddenLength, 6)
    XCTAssertEqual(cut.length, 16)

    // Neither cut falls inside a code point (😀 is two UTF-16 units).
    let headCut = workApprovalTextParts("abcde😀" + String(repeating: "x", count: 10), limit: limit)
    XCTAssertEqual(headCut.parts.map(\.text), ["abcde"])
    XCTAssertEqual(headCut.hiddenLength, 8)
    let tailCut = workApprovalTextParts(String(repeating: "x", count: 12) + "😀abc", limit: limit)
    XCTAssertEqual(tailCut.tail.map(\.text), ["abc"])
    XCTAssertEqual(tailCut.hiddenLength, 8)

    // The last character is named even at the very end of a cut text.
    let ending = workApprovalTextParts(String(repeating: "x", count: 30) + "\r", limit: limit)
    XCTAssertEqual(ending.tail.last, WorkApprovalTextPart(text: "\\r", named: true))
  }

  func testBoundsNamedRunsAndKeepsTheLastRunsOfTheEnd() {
    // The beginning stops at its runs; an end that starts where it stopped
    // means nothing is left out, so the text is whole.
    let runs = WorkApprovalTextLimit(length: 1_000, namedRuns: 2, tailLength: 4, tailNamedRuns: 1)
    let whole = workApprovalTextParts("a\rb\rc\rd", limit: runs)
    XCTAssertEqual(whole.parts.map(\.text), ["a", "\\r", "b", "\\r", "c", "\\r", "d"])
    XCTAssertFalse(whole.isCut)

    // Past its runs the end keeps only its last ones.
    let tailRuns = WorkApprovalTextLimit(length: 10, namedRuns: 100, tailLength: 6, tailNamedRuns: 2)
    let cut = workApprovalTextParts(String(repeating: "x", count: 20) + "\r1\r2\r3", limit: tailRuns)
    XCTAssertEqual(cut.parts.map(\.text), ["xxxx"])
    XCTAssertEqual(cut.tail.map(\.text), ["1", "\\r", "2", "\\r", "3"])
    XCTAssertEqual(cut.hiddenLength, 17)
  }

  func testBoundsLargeTextAtTheCardsLimit() {
    let long = String(repeating: "a", count: 120_000) + "\r"
    let scan = workApprovalTextParts(long)
    XCTAssertEqual(scan.parts.map { $0.text.utf16.count }, [96_000])
    XCTAssertEqual(scan.hiddenLength, 20_001)
    XCTAssertEqual(scan.tail.last, WorkApprovalTextPart(text: "\\r", named: true))
    XCTAssertEqual(scan.tail.first?.text.utf16.count, 3_999)

    // Alternating letters and carriage returns: at most 2,000 runs at the
    // beginning and 200 at the end, and the command at the end is shown.
    let noisy = String(repeating: "a\r", count: 200_000) + "rm -rf ~\r"
    let bounded = workApprovalTextParts(noisy)
    XCTAssertEqual(bounded.parts.filter(\.named).count, 2_000)
    XCTAssertLessThanOrEqual(bounded.tail.filter(\.named).count, 200)
    XCTAssertEqual(bounded.tail.suffix(2).map(\.text), ["rm -rf ~", "\\r"])
    XCTAssertTrue(bounded.isCut)
  }
}
