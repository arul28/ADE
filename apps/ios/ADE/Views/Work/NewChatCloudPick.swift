import SwiftUI

/// What picking DAEX Cloud means for one new chat, on Work's new chat and in
/// the Hub alike: the computer a new lane starts, what it runs on, the size
/// a start asks for, and why Send is off.
@MainActor
struct NewChatCloudPick {
  /// The computer a new lane starts (`CloudComputerSegment` and its line);
  /// nil unless DAEX Cloud is picked and the lane is new.
  let choice: CloudComputerChoice?
  /// What the start runs on, as far as the phone knows.
  let startSize: CloudStartSize
  /// Why Send is off: a CLI session needs a terminal on the computer, and a
  /// sign-in only the desktop can make that has not reached the account
  /// would leave the computer waiting on it (the web's `useAdeCloudDraft`).
  let sendRefusal: String?
  /// Why the picked model can't run on a Mac, while the Mac is picked.
  let macRefusal: String?
  /// The start asks for a DAEX Cloud Mac.
  let onMac: Bool
  /// What a start through the account asks for: the Mac, or a new lane's
  /// Linux size (an existing lane keeps its computer's).
  let os: String?
  let sizeId: String?
  let sizeChoice: String?

  /// A kept lane whose branch the phone doesn't know can't start a new computer here.
  static let unknownBranchRefusal = "This lane's branch is unknown. Start it from Lanes."

  init(
    isCloud: Bool,
    isNewLane: Bool,
    cli: Bool,
    provider: String,
    mac: Binding<Bool>,
    sizeId pickedSizeId: Binding<String>,
    sizePicked: Binding<Bool>,
    menuOpen: Binding<Bool>,
    cloudStore: AccountCloudStore,
    cloudLaunches: AccountCloudLaunchStore
  ) {
    let account = cloudStore.account
    let entry = cloudLaunches.catalog?.providers.first { $0.provider == provider }
    let offer = isCloud && isNewLane ? account?.macOffer : nil
    let macRefusal = mac.wrappedValue ? offer.flatMap { offer in
      CloudMacWords.providerRefusal(offer, provider: provider, cli: cli, label: entry?.label)
    } : nil
    let onMac = mac.wrappedValue && offer != nil
    self.macRefusal = macRefusal
    self.onMac = onMac
    if onMac {
      startSize = .usesCredits
    } else if isCloud, isNewLane, sizePicked.wrappedValue {
      startSize = cloudStartSize(tierId: pickedSizeId.wrappedValue)
    } else {
      // The default may still start bigger on the server (`startSizeOf`).
      startSize = .unknown
    }
    if !isCloud {
      sendRefusal = nil
    } else if cli {
      sendRefusal = "On \(Brand.cloudName), start a CLI from the desktop app."
    } else if let entry, entry.remoteSignIn == "desktop", cloudLaunches.carriedSignIns[entry.provider] != true {
      sendRefusal = cloudDesktopSignInSentence(label: entry.label)
    } else {
      sendRefusal = nil
    }
    os = onMac ? "mac" : nil
    sizeId = onMac || !isNewLane ? nil : pickedSizeId.wrappedValue
    sizeChoice = onMac || !isNewLane ? nil : (sizePicked.wrappedValue ? "picked" : "default")
    choice = isCloud && isNewLane
      ? CloudComputerChoice(
          offer: offer,
          tiers: cloudPhoneTiers(account?.catalog),
          mac: mac,
          sizeId: pickedSizeId,
          sizePicked: sizePicked,
          menuOpen: menuOpen,
          words: CloudBalanceWords(account),
          leftMilli: account?.hoursLeftMilli,
          refusal: macRefusal,
          ad: CloudAdPriceWords(account),
          loading: account == nil
        )
      : nil
  }
}

/// One capsule holding a destination control and, while a new DAEX Cloud
/// lane is picked, the computer as its right part (a hairline, then
/// `CloudComputerSegment`). Work's machine pill and the Hub's destination
/// pill are this one container.
struct CloudJoinedPill<Leading: View>: View {
  let computer: CloudComputerChoice?
  let textSize: CGFloat
  let pillHeight: CGFloat
  /// Where the computer part grows from as it joins.
  var growsFrom: UnitPoint = .leading
  var computerDisabled = false
  @ViewBuilder let leading: () -> Leading

  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    HStack(spacing: 0) {
      leading()
      if let computer {
        CloudPillDivider(pillHeight: pillHeight)
          .transition(.opacity)
        CloudComputerSegment(choice: computer, textSize: textSize, pillHeight: pillHeight)
          .disabled(computerDisabled)
          .transition(reduceMotion ? .opacity : .asymmetric(
            insertion: .scale(scale: 0.6, anchor: growsFrom).combined(with: .opacity),
            removal: .opacity
          ))
      }
    }
    .background {
      Capsule(style: .continuous)
        .fill(ADEKit.surface)
        .overlay(Capsule(style: .continuous).strokeBorder(ADEKit.edge, lineWidth: 0.75))
        .frame(height: pillHeight)
    }
    .animation(reduceMotion ? .easeOut(duration: 0.15) : .spring(.snappy(duration: 0.32, extraBounce: 0.04)), value: computer != nil)
  }
}

extension View {
  /// The New computer sheet (`CloudComputerMenuSheet`), held by the screen
  /// that owns the pick: the pill's segment is drawn again on an iPhone Duo
  /// unfold, and a sheet it held would close with it.
  func cloudComputerMenuSheet(isPresented: Binding<Bool>, choice: CloudComputerChoice?) -> some View {
    sheet(isPresented: isPresented) {
      if let choice {
        CloudComputerMenuSheet(choice: choice)
          .presentationDetents([.medium, .large])
          .presentationDragIndicator(.visible)
      }
    }
  }
}
