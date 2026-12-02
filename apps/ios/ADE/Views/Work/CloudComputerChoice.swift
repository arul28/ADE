import SwiftUI

// The computer a new DAEX Cloud lane starts: Linux and its size, or a Mac.
// The pill's segment, the line under the pills, and the New computer sheet.
// Every number is the server's catalog's; the phone only words it.

/// What a send on DAEX Cloud starts, before it starts: Linux and its size, or
/// a Mac. Every number is the server's catalog's. The machine pill's right
/// part (`CloudComputerSegment`) opens the menu (the desktop's
/// `CloudSizeButton`); the line under the pills says only what the pill
/// doesn't: the shape and the price.
struct CloudComputerChoice {
  /// Nil: the account is offered no Mac, so the menu lists only Linux sizes.
  let offer: CloudMacOffer?
  /// The catalog's Linux sizes, smallest first; empty before it is read.
  let tiers: [CloudPhoneTier]
  @Binding var mac: Bool
  /// The Linux size the start asks for (`cloudDefaultStartSizeId` until picked).
  @Binding var sizeId: String
  /// The person chose the size: the start sends `picked`, so the server
  /// never moves it to a bigger one on its own.
  @Binding var sizePicked: Bool
  /// The New computer sheet is open; the screen that owns the pick holds it
  /// (`cloudComputerMenuSheet`).
  @Binding var menuOpen: Bool
  let words: CloudBalanceWords
  /// Every credit the account can spend now; nil before the account is read.
  let leftMilli: Int?
  /// Why the picked model can't run on the Mac, while the Mac is picked.
  let refusal: String?
  /// Both prices under Pricing v3, as the DAEX Cloud page and the Mac's page read them.
  let ad: CloudAdPriceWords?
  /// The account isn't read yet: the pill holds its place, not pressable.
  var loading = false

  var onMac: CloudMacOffer? { mac ? offer : nil }
  var current: CloudPhoneTier? { tiers.first { $0.id == sizeId } ?? tiers.first { $0.id == cloudDefaultStartSizeId } }
  /// Anything to pick: a size or the Mac.
  var hasChoices: Bool { !tiers.isEmpty || offer != nil }
  /// The pill's word: "Mac", else the size ("Small").
  var label: String { onMac != nil ? "Mac" : current?.label ?? "Small" }
}

/// The right part of the DAEX Cloud machine pill while a new lane is picked:
/// the kind's logo (Tux or Apple), the size word or "Mac", one chevron. A tap
/// opens `CloudComputerMenuSheet` (the screen presents it). It draws no capsule of its own: the pill it
/// sits in does (`WorkNewChatMachineDropdown`, the Hub's destination).
struct CloudComputerSegment: View {
  let choice: CloudComputerChoice
  /// The pill's text size and visible height, which follow the text size.
  var textSize: CGFloat = 13
  var pillHeight: CGFloat = 34

  var body: some View {
    let mac = choice.onMac != nil
    Button {
      choice.menuOpen = true
    } label: {
      HStack(spacing: 4) {
        CloudKindLogo(mac: mac, size: (textSize * (mac ? 0.95 : 1.05)).rounded())
          .foregroundStyle(ADEColor.textPrimary)
          .offset(y: mac ? -0.5 : 0)
          .contentTransition(.opacity)
        Text(choice.label)
          .font(.system(size: textSize, weight: .semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .lineLimit(1)
          .fixedSize()
          .contentTransition(.interpolate)
        Image(systemName: "chevron.up.chevron.down")
          .font(.system(size: (textSize * 0.7).rounded(), weight: .semibold))
          .foregroundStyle(ADEColor.textMuted)
      }
      .padding(.leading, 7)
      .padding(.trailing, (textSize * 0.77).rounded())
      // Hit height at least 44 pt; the capsule drawn around it stays `pillHeight`.
      .frame(minHeight: max(44, pillHeight))
      .contentShape(Rectangle())
    }
    .buttonStyle(CloudPillZonePressStyle(edge: .trailing, pillHeight: pillHeight))
    .redacted(reason: choice.loading && !choice.hasChoices ? .placeholder : [])
    .disabled(!choice.hasChoices)
    .accessibilityLabel("Computer")
    .accessibilityValue(choice.loading && !choice.hasChoices ? "Loading" : mac ? "Mac" : "Linux, \(choice.label)")
    .accessibilityHint("Choose Linux or Mac and the size.")
    .adeInspectable("Cloud.ComputerSegment")
  }
}

/// The hairline between the two parts of a joined pill.
struct CloudPillDivider: View {
  var pillHeight: CGFloat = 34

  var body: some View {
    Rectangle()
      .fill(ADEColor.textPrimary.opacity(0.14))
      .frame(width: 1, height: (pillHeight * 0.5).rounded())
      .accessibilityHidden(true)
  }
}

/// One part of a joined pill when pressed: its half of the capsule lights,
/// the other half stays still (`both`: a pill of one part).
struct CloudPillZonePressStyle: ButtonStyle {
  enum Edge { case leading, trailing, both }
  let edge: Edge
  var pillHeight: CGFloat = 34

  func makeBody(configuration: Configuration) -> some View {
    let r = pillHeight / 2
    let shape = UnevenRoundedRectangle(
      topLeadingRadius: edge != .trailing ? r : 0,
      bottomLeadingRadius: edge != .trailing ? r : 0,
      bottomTrailingRadius: edge != .leading ? r : 0,
      topTrailingRadius: edge != .leading ? r : 0,
      style: .continuous
    )
    configuration.label
      .background {
        shape
          .fill(ADEColor.textPrimary.opacity(configuration.isPressed ? 0.09 : 0))
          .frame(height: pillHeight)
      }
      .animation(.easeOut(duration: configuration.isPressed ? 0.05 : 0.2), value: configuration.isPressed)
  }
}

/// The one line under the pills: the computer's shape and price (the pill
/// already says Linux or Mac and the size), or why the model can't run on the Mac.
struct CloudComputerLine: View {
  let choice: CloudComputerChoice

  /// 12 pt at the default size, and no larger than the pills above it.
  @ScaledMetric(relativeTo: .caption) private var scaledText: CGFloat = 12
  private var font: Font { .system(size: min(scaledText, workPillMaxTextSize)).monospacedDigit() }

  var body: some View {
    Group {
      if choice.onMac != nil, let refusal = choice.refusal {
        line(refusal)
          .foregroundStyle(ADEColor.warning)
          .fixedSize(horizontal: false, vertical: true)
      } else if let words {
        // One line: the shape and the price when they fit, else the price
        // alone (the sheet still shows the shape); two lines at most.
        ViewThatFits(in: .horizontal) {
          line(words.full).lineLimit(1)
          line(words.price).lineLimit(2)
        }
        .foregroundStyle(ADEColor.textSecondary)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .adeInspectable("Cloud.StartLine")
  }

  private func line(_ text: String) -> some View {
    Text(text)
      .font(font)
      .contentTransition(.numericText())
  }

  private var words: (full: String, price: String)? {
    if let offer = choice.onMac {
      return (CloudStartWords.mac(offer, words: choice.words, ad: choice.ad), CloudStartWords.macPrice(offer, words: choice.words, ad: choice.ad))
    }
    return choice.current.map {
      (CloudStartWords.linux($0, words: choice.words, ad: choice.ad), CloudStartWords.linuxPrice($0, words: choice.words, ad: choice.ad))
    }
  }
}

/// A press that answers at once: a small scale, springing back.
struct CloudPressStyle: ButtonStyle {
  var scale: CGFloat = 0.98
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .scaleEffect(configuration.isPressed && !reduceMotion ? scale : 1)
      .opacity(configuration.isPressed && reduceMotion ? 0.7 : 1)
      .animation(.snappy(duration: 0.16), value: configuration.isPressed)
  }
}

/// The computer menu of a new DAEX Cloud lane on the phone: the desktop's
/// size menu (`CloudSizeButton`). On top, what the start gets (its kind, size,
/// shape, price and the time the credits last), on the dusk sky; under it
/// Linux | Mac while a Mac is offered; then a row per Linux size (shape, time
/// left, price; what a Full computer runs) or the Mac. A pick updates the top
/// and the pill at once; the sheet stays open until Done.
struct CloudComputerMenuSheet: View {
  let choice: CloudComputerChoice

  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @ObservedObject private var cloudStore = AccountCloudStore.shared
  @State private var macStopOpen = false
  @Namespace private var selection
  @ScaledMetric(relativeTo: .subheadline) private var rowIcon: CGFloat = 12
  @ScaledMetric(relativeTo: .headline) private var titleLogo: CGFloat = 14

  private var onMac: CloudMacOffer? { choice.onMac }
  private var current: CloudPhoneTier? { choice.current }

  private var pickAnimation: Animation {
    reduceMotion ? .easeInOut(duration: 0.18) : .spring(.snappy(duration: 0.34, extraBounce: 0.06))
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          summary
          if choice.offer != nil { kindSwitch }
          ZStack(alignment: .top) {
            if let offer = onMac {
              macCard(offer)
                .transition(reduceMotion ? .opacity : .move(edge: .trailing).combined(with: .opacity))
            } else {
              sizeList
                .transition(reduceMotion ? .opacity : .move(edge: .leading).combined(with: .opacity))
            }
          }
          if let footnote {
            Text(footnote)
              .font(.caption)
              .foregroundStyle(ADEColor.textMuted)
              .fixedSize(horizontal: false, vertical: true)
              .padding(.horizontal, 4)
              .transition(.opacity)
          }
        }
        .padding(16)
        // A readable measure on the wide inner display; the sheet's own width on a phone.
        .frame(maxWidth: 560)
        .frame(maxWidth: .infinity)
      }
      .scrollBounceBehavior(.basedOnSize)
      .background(ADEColor.pageBackground.ignoresSafeArea())
      .navigationTitle(choice.offer == nil ? "Computer size" : "New computer")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button("Done") { dismiss() }
        }
      }
    }
    .sensoryFeedback(.selection, trigger: choice.mac)
    .sensoryFeedback(.selection, trigger: choice.sizeId)
    .adeInspectable("Cloud.ComputerMenu")
  }

  // MARK: Summary

  /// What the start gets, on the sky: the size's cloud (or the Apple logo),
  /// "Linux · Medium", its shape, its price, and how long the credits last.
  private var summary: some View {
    let title = onMac != nil ? (onMac?.label ?? "Mac") : choice.offer == nil ? (current?.label ?? "Small") : "Linux · \(current?.label ?? "Small")"
    let shape = onMac.map(CloudMacWords.shapeText) ?? current.map { "\($0.cpu) CPU · \(cloudGbText($0.memoryGb)) GB" }
    let priceText = onMac.map { Self.capitalized(CloudMacWords.rateText($0, words: choice.words, ad: choice.ad)) } ?? current.map(price)
    let left = timeLeft
    // At accessibility sizes the tile goes and the time left takes its own
    // line, so the title never truncates.
    let large = dynamicTypeSize.isAccessibilitySize
    let leftText: AnyView? = left.map { left in
      // "20 h left"; a size that uses no credits says "Unlimited" alone.
      let value = Text(left).font(.title3.weight(.semibold).monospacedDigit()).foregroundStyle(CloudBrandColor.lamp)
      return AnyView(
        Group {
          if left == "Unlimited" {
            value
          } else {
            Text("\(value) \(Text("left").font(.caption).foregroundStyle(CloudBrandColor.skyText2))")
          }
        }
        .lineLimit(1)
        .fixedSize()
        .contentTransition(.numericText())
      )
    }
    return HStack(alignment: .center, spacing: 14) {
      if !large {
        ZStack {
          RoundedRectangle(cornerRadius: 14, style: .continuous)
            .fill(CloudBrandColor.glass)
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(CloudBrandColor.glassEdge, lineWidth: 1))
          if onMac != nil {
            CloudKindLogo(mac: true, size: 26)
              .foregroundStyle(CloudBrandColor.skyText)
              .transition(.scale(scale: 0.6).combined(with: .opacity))
          } else {
            CloudSizeIcon(tierId: current?.id, height: 26, vivid: true)
              .transition(.scale(scale: 0.6).combined(with: .opacity))
          }
        }
        .frame(width: 58, height: 58)
      }
      VStack(alignment: .leading, spacing: 3) {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          if onMac == nil, choice.offer != nil {
            CloudKindLogo(mac: false, size: titleLogo)
              .foregroundStyle(CloudBrandColor.skyText)
              .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 }
          }
          Text(title)
            .font(.headline)
            .foregroundStyle(CloudBrandColor.skyText)
            .lineLimit(large ? 2 : 1)
            .minimumScaleFactor(0.8)
            .contentTransition(.interpolate)
          if !large {
            Spacer(minLength: 8)
            leftText
          }
        }
        if large { leftText }
        if let shape {
          Text(shape)
            .font(.footnote.monospacedDigit())
            .foregroundStyle(CloudBrandColor.skyText2)
            .contentTransition(.numericText())
        }
        if let priceText {
          Text(priceText)
            .font(.footnote.weight(.medium).monospacedDigit())
            .foregroundStyle(CloudBrandColor.skyText)
            .fixedSize(horizontal: false, vertical: true)
            .contentTransition(.numericText())
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(14)
    .background {
      CloudSky(moon: false, bank: false)
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
    }
    .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(CloudBrandColor.glassEdge, lineWidth: 1))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel([title, shape, priceText, left.map { $0 == "Unlimited" ? $0 : "\($0) left" }].compactMap { $0 }.joined(separator: ", "))
    .adeInspectable("Cloud.ComputerMenu.Summary")
  }

  /// How long the credits left last on the pick, at the price paid now.
  private var timeLeft: String? {
    guard let leftMilli = choice.leftMilli else { return nil }
    if let offer = onMac { return CloudMacWords.timeAt(offer, leftMilli: leftMilli, ad: choice.ad) }
    return current.map { $0.atPriceNow(cloudPricing()).hoursLeftLabel(leftMilli) }
  }

  private func price(_ tier: CloudPhoneTier) -> String {
    choice.ad?.rate(tier.ratePair) ?? choice.words.uses(tier)
  }

  // MARK: Linux | Mac

  private var kindSwitch: some View {
    HStack(spacing: 0) {
      kindSegment(mac: false)
      kindSegment(mac: true)
    }
    .padding(3)
    .background(ADEKit.track, in: Capsule(style: .continuous))
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Linux or Mac")
  }

  private func kindSegment(mac: Bool) -> some View {
    let on = choice.mac == mac
    return Button {
      guard !on else { return }
      withAnimation(pickAnimation) { choice.mac = mac }
    } label: {
      HStack(spacing: 6) {
        CloudKindLogo(mac: mac, size: 14)
        Text(mac ? "Mac" : "Linux")
          .font(.subheadline.weight(.semibold))
      }
      .foregroundStyle(on ? ADEColor.textPrimary : ADEColor.textSecondary)
      .frame(maxWidth: .infinity, minHeight: 36)
      .background {
        if on {
          Capsule(style: .continuous)
            .fill(ADEColor.cardBackground)
            .overlay(Capsule(style: .continuous).strokeBorder(CloudBrandColor.mark.opacity(0.35), lineWidth: 1))
            .shadow(color: Color.black.opacity(0.12), radius: 3, y: 1)
            .matchedGeometryEffect(id: "kind", in: selection)
        }
      }
      .contentShape(Capsule(style: .continuous))
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(on ? .isSelected : [])
    .adeInspectable(mac ? "Cloud.ComputerMenu.Mac" : "Cloud.ComputerMenu.Linux")
  }

  // MARK: Linux sizes

  @ViewBuilder
  private var sizeList: some View {
    VStack(spacing: 8) {
      if choice.tiers.isEmpty {
        ForEach(0..<3, id: \.self) { _ in
          placeholderRow
        }
      } else {
        ForEach(choice.tiers) { tier in sizeRow(tier) }
      }
    }
  }

  private var placeholderRow: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text("Medium  4 CPU · 8 GB")
        .font(.subheadline.weight(.semibold))
      Text("8 credits an hour")
        .font(.footnote)
    }
    .foregroundStyle(ADEColor.textSecondary)
    .redacted(reason: .placeholder)
    .padding(.horizontal, 14)
    .padding(.vertical, 12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(ADEColor.cardBackground, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .accessibilityLabel("Loading sizes")
  }

  /// A size this account can't start now while a Small still runs (no
  /// credits for it): the server's sentence. When every size is refused the
  /// composer says why, and the rows stay as they are.
  private func blocked(_ tier: CloudPhoneTier) -> String? {
    guard cloudStore.startRefusal(.small) == nil else { return nil }
    return cloudStore.startRefusal(cloudStartSize(tierId: tier.id))
  }

  private func sizeRow(_ tier: CloudPhoneTier) -> some View {
    let chosen = onMac == nil && tier.id == current?.id
    let refusal = blocked(tier)
    let now = tier.atPriceNow(cloudPricing())
    let lasts = choice.leftMilli.map { now.hoursLeftLabel($0) }
    let shape = "\(tier.cpu) CPU · \(cloudGbText(tier.memoryGb)) GB"
    let stacks = dynamicTypeSize.isAccessibilitySize
    let indent = rowIcon * 1.5 + 10
    return Button {
      withAnimation(pickAnimation) {
        choice.sizeId = tier.id
        choice.sizePicked = true
        choice.mac = false
      }
    } label: {
      // The desktop row: name, shape, time left and the check on one line;
      // the price under it; a Full computer's tag and what it runs last.
      VStack(alignment: .leading, spacing: 4) {
        HStack(alignment: .center, spacing: 10) {
          CloudSizeIcon(tierId: tier.id, height: rowIcon)
          Text(tier.label)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(ADEColor.textPrimary)
            .lineLimit(1)
            .layoutPriority(1)
          if !stacks {
            Text(shape)
              .font(.footnote.monospacedDigit())
              .foregroundStyle(ADEColor.textMuted)
              .lineLimit(1)
          }
          Spacer(minLength: 6)
          if refusal != nil {
            Text("Needs credits")
              .font(.footnote.weight(.semibold))
              .foregroundStyle(ADEColor.warning)
              .fixedSize()
          } else if let lasts {
            Text(lasts)
              .font(.footnote.weight(.semibold).monospacedDigit())
              .foregroundStyle(chosen ? CloudBrandColor.mark : ADEColor.textPrimary)
              .lineLimit(1)
              .fixedSize()
          }
          Image(systemName: "checkmark.circle.fill")
            .font(.system(size: 17, weight: .semibold))
            .foregroundStyle(CloudBrandColor.mark)
            .scaleEffect(chosen ? 1 : 0.3)
            .opacity(chosen ? 1 : 0)
            .accessibilityHidden(true)
        }
        VStack(alignment: .leading, spacing: 4) {
          if stacks {
            Text(shape)
              .font(.footnote.monospacedDigit())
              .foregroundStyle(ADEColor.textMuted)
          }
          Text(price(tier))
            .font(.footnote.monospacedDigit())
            .foregroundStyle(ADEColor.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
          if tier.full {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
              Text("Full computer")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(CloudBrandColor.mark)
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(CloudBrandColor.violet.opacity(0.14), in: Capsule())
                .fixedSize()
              Text(tier.runs)
                .font(.footnote)
                .foregroundStyle(ADEColor.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            }
          }
        }
        .padding(.leading, indent)
      }
      .opacity(refusal == nil ? 1 : 0.55)
      .padding(.horizontal, 14)
      .padding(.vertical, 12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background { rowPlane(chosen: chosen) }
      .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
    .buttonStyle(CloudPressStyle())
    .disabled(refusal != nil)
    .accessibilityElement(children: .combine)
    .accessibilityLabel("\(tier.label), \(shape)")
    .accessibilityValue([lasts.map { "\($0) left" }, price(tier)].compactMap { $0 }.joined(separator: ", "))
    .accessibilityAddTraits(chosen ? .isSelected : [])
    .accessibilityHint(refusal ?? "")
    .adeInspectable("Cloud.ComputerMenu.Size", metadata: ["size": tier.id])
  }

  /// The row's plane; the chosen one's violet highlight slides from row to row.
  private func rowPlane(chosen: Bool) -> some View {
    let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
    return ZStack {
      shape.fill(ADEColor.cardBackground)
      shape.strokeBorder(ADEKit.edge, lineWidth: 0.75)
      if chosen {
        shape
          .fill(CloudBrandColor.violet.opacity(0.12))
          .overlay(shape.strokeBorder(CloudBrandColor.mark.opacity(0.6), lineWidth: 1.25))
          .matchedGeometryEffect(id: "size", in: selection, isSource: true)
          .transition(.opacity)
      }
    }
  }

  /// Only while the size is the unpicked default: the server's rule
  /// (`startSizeOf`) may start a Medium for a project whose setup needed it.
  private var footnote: String? {
    guard onMac == nil, !choice.sizePicked, choice.sizeId == cloudDefaultStartSizeId, !choice.tiers.isEmpty else { return nil }
    let small = choice.tiers.first { $0.id == cloudDefaultStartSizeId }?.label ?? "Small"
    let medium = choice.tiers.first { $0.id == "medium" }?.label ?? "Medium"
    return "Default: \(small), or \(medium) if this project needed it."
  }

  // MARK: Mac

  private func macCard(_ offer: CloudMacOffer) -> some View {
    let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
    // As a size row: no credits for it while a Small still runs.
    let needsCredits = cloudStore.startRefusal(.small) == nil && cloudStore.startRefusal(.usesCredits) != nil
    return VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .center, spacing: 10) {
        CloudKindLogo(mac: true, size: rowIcon + 3)
          .foregroundStyle(ADEColor.textPrimary)
        Text(offer.label ?? "Mac")
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .layoutPriority(1)
        Spacer(minLength: 4)
        if needsCredits {
          Text("Needs credits")
            .font(.footnote.weight(.semibold))
            .foregroundStyle(ADEColor.warning)
            .fixedSize()
        }
        Image(systemName: "checkmark.circle.fill")
          .font(.system(size: 17, weight: .semibold))
          .foregroundStyle(CloudBrandColor.mark)
          .accessibilityHidden(true)
      }
      VStack(alignment: .leading, spacing: 6) {
        Text("macOS with Xcode and the Simulator.")
          .font(.footnote)
          .foregroundStyle(ADEColor.textSecondary)
          .fixedSize(horizontal: false, vertical: true)
        // Why the picked model can't run on a Mac (the server's sentence).
        if let refused = choice.refusal {
          Text(refused)
            .font(.footnote)
            .foregroundStyle(ADEColor.warning)
            .fixedSize(horizontal: false, vertical: true)
        }
        if let keeps = offer.keeps {
          Button {
            withAnimation(reduceMotion ? nil : .snappy(duration: 0.22)) { macStopOpen.toggle() }
          } label: {
            HStack(spacing: 5) {
              Text("What stays when it stops")
                .font(.footnote.weight(.medium))
              Image(systemName: "chevron.down")
                .font(.caption2.weight(.bold))
                .rotationEffect(.degrees(macStopOpen ? 180 : 0))
            }
            .foregroundStyle(ADEColor.textSecondary)
            .padding(.vertical, 2)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityValue(macStopOpen ? "Open" : "Closed")
          if macStopOpen {
            Text(keeps)
              .font(.footnote)
              .foregroundStyle(ADEColor.textSecondary)
              .fixedSize(horizontal: false, vertical: true)
              .transition(.opacity)
          }
        }
      }
      .padding(.leading, rowIcon * 1.5 + 10)
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background {
      ZStack {
        shape.fill(ADEColor.cardBackground)
        shape.fill(CloudBrandColor.violet.opacity(0.12))
        shape.strokeBorder(CloudBrandColor.mark.opacity(0.6), lineWidth: 1.25)
      }
    }
    .accessibilityElement(children: .contain)
    .adeInspectable("Cloud.ComputerMenu.MacCard")
  }

  /// `capitalizeCloudPhrase`: the first letter up, the rest as written.
  private static func capitalized(_ text: String) -> String {
    text.prefix(1).uppercased() + text.dropFirst()
  }
}

/// The start line's words (`CloudComputerLine`): the shape and the price as
/// every price on the phone reads it, the Mac's by the minute and a size's by
/// the hour (the catalog's units). The pill says Linux or Mac and the size.
enum CloudStartWords {
  /// "6 CPU · 8 GB · 20 GB drive · 4 credits a minute with ads · 5 with no ads".
  static func mac(_ offer: CloudMacOffer, words: CloudBalanceWords, ad: CloudAdPriceWords?) -> String {
    "\(CloudMacWords.shapeText(offer)) · \(macPrice(offer, words: words, ad: ad))"
  }

  /// The Mac's price alone, for a line too narrow for the shape.
  static func macPrice(_ offer: CloudMacOffer, words: CloudBalanceWords, ad: CloudAdPriceWords?) -> String {
    CloudMacWords.rateText(offer, words: words, ad: ad)
  }

  /// "2 CPU · 4 GB · Free with ads · 1 credit an hour with no ads".
  static func linux(_ tier: CloudPhoneTier, words: CloudBalanceWords, ad: CloudAdPriceWords?) -> String {
    "\(tier.cpu) CPU · \(cloudGbText(tier.memoryGb)) GB · \(linuxPrice(tier, words: words, ad: ad))"
  }

  /// A size's price alone, for a line too narrow for the shape.
  static func linuxPrice(_ tier: CloudPhoneTier, words: CloudBalanceWords, ad: CloudAdPriceWords?) -> String {
    ad?.rate(tier.ratePair) ?? (tier.usesHours ? words.hourly(milli: tier.multiplierMilli) : "Free")
  }
}
