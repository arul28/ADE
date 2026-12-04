import SwiftUI
import UIKit
import AVKit

// MARK: - Composer fold

/// The one animation the composer fold rides. A single spring on the collapsed
/// state, applied where the state changes rather than as an `.animation(_:value:)`
/// modifier, so the card's height is the only thing interpolated and nothing
/// animates the change twice.
let workComposerFoldAnimation: Animation = .snappy(duration: 0.26, extraBounce: 0.02)

/// Minimum downward travel that counts as a fold swipe. Short enough to feel
/// like a flick, long enough that it is never a mis-read tap or a text
/// selection drag.
let workComposerFoldSwipeThreshold: CGFloat = 40

/// What a finished drag on the composer card means.
enum WorkComposerFoldGesture: Equatable {
  case collapse
  case expand
  case ignore
}

/// Classifies a drag on the composer card.
///
/// A swipe only counts when it is mostly vertical — a mostly horizontal drag is
/// the attachment tray scrolling or a text selection, and stealing it would
/// make both unusable. Direction is read against the current state so the same
/// gesture never toggles back and forth mid-drag.
func workComposerFoldGesture(
  translation: CGSize,
  collapsed: Bool
) -> WorkComposerFoldGesture {
  let dy = translation.height
  let dx = abs(translation.width)
  guard abs(dy) >= workComposerFoldSwipeThreshold, abs(dy) > dx * 1.5 else { return .ignore }
  if dy > 0 { return collapsed ? .ignore : .collapse }
  return collapsed ? .expand : .ignore
}

/// Height the folded card shows of the field: whole lines, never a sliced one.
///
/// The fold clips the field rather than re-measuring it, so the clip window has
/// to land on a line boundary itself — a window sized from a padded height cuts
/// the next line in half and shows a band of glyph tops under the first line.
func workComposerFoldedFieldHeight(lineHeight: CGFloat, lines: Int = 1) -> CGFloat {
  ceil(lineHeight) * CGFloat(max(1, lines))
}

/// Where the folded field's scroll offset belongs, or `nil` to leave it alone.
///
/// A draft that was typed past the bottom of the field is scrolled when the
/// fold lands, and clipping a scrolled field shows whatever half-line the
/// offset happens to sit on. Folded means "the start of the draft", so the
/// offset goes back to the top and stays there until the card expands again.
func workComposerFoldedContentOffsetY(collapsed: Bool, current: CGFloat) -> CGFloat? {
  guard collapsed, current > 0.5 else { return nil }
  return 0
}

/// The composer's fold state: what the card shows and whether the keyboard is
/// up. Collapsed is a view mode only — nothing is unstaged, and the draft is
/// untouched.
struct WorkComposerFoldState: Equatable {
  var collapsed: Bool
  var focused: Bool

  static let expanded = WorkComposerFoldState(collapsed: false, focused: false)
}

/// Every way the fold can change.
enum WorkComposerFoldIntent: Equatable {
  /// Swipe down on the card: fold to one line and put the keyboard away.
  case collapse
  /// Swipe up on the folded card, or a tap on the compact tray.
  case expand
  /// The field reported focus (the user tapped into it, or a restore pushed
  /// focus there). Typing is always an escape from the folded state.
  case focusChanged(Bool)
}

/// Pure transition for the composer fold.
///
/// `canCompose` is false while a question gates the field; expanding then must
/// not raise a keyboard over a field that rejects every keystroke.
func workComposerFoldTransition(
  _ state: WorkComposerFoldState,
  intent: WorkComposerFoldIntent,
  canCompose: Bool
) -> WorkComposerFoldState {
  switch intent {
  case .collapse:
    return WorkComposerFoldState(collapsed: true, focused: false)
  case .expand:
    return WorkComposerFoldState(collapsed: false, focused: canCompose)
  case .focusChanged(let focused):
    return WorkComposerFoldState(collapsed: focused ? false : state.collapsed, focused: focused)
  }
}

// MARK: - Thread chrome glass

/// The one surface every control floating over the chat thread uses: the
/// header buttons, the title, the composer, the badge chips and the
/// jump-to-latest button. Liquid Glass, so the transcript scrolling underneath
/// stays visible (blurred) through it.
///
/// Reduce Transparency swaps the glass for an opaque fill — a see-through
/// control over moving prose is exactly what that setting asks us not to draw.
struct WorkChatGlassSurface<S: Shape>: ViewModifier {
  let shape: S
  var interactive: Bool = false
  var tint: Color? = nil

  @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

  func body(content: Content) -> some View {
    if reduceTransparency {
      content
        .background(ADEColor.cardBackground, in: shape)
        .overlay(shape.stroke(ADEColor.glassBorder, lineWidth: 0.75))
    } else {
      content
        .glassEffect(glass, in: shape)
    }
  }

  private var glass: Glass {
    var glass = Glass.regular
    if let tint { glass = glass.tint(tint) }
    if interactive { glass = glass.interactive() }
    return glass
  }
}

extension View {
  func workChatGlass<S: Shape>(
    in shape: S,
    interactive: Bool = false,
    tint: Color? = nil
  ) -> some View {
    modifier(WorkChatGlassSurface(shape: shape, interactive: interactive, tint: tint))
  }
}

/// Round glass button used by the thread header (back, actions) and the
/// jump-to-latest control. The glyph is the only content.
struct WorkChatGlassCircleLabel: View {
  let systemName: String
  var size: CGFloat = 44
  var glyphSize: CGFloat = 17
  var tint: Color = ADEColor.textPrimary

  var body: some View {
    Image(systemName: systemName)
      .font(.system(size: glyphSize, weight: .semibold))
      .foregroundStyle(tint)
      .frame(width: size, height: size)
      .contentShape(Circle())
      .workChatGlass(in: Circle(), interactive: true)
  }
}

/// Abbreviate a token count the way the desktop usage row does: 1100 -> "1.1k",
/// 19,246 -> "19.2k", 1_500_000 -> "1.5M". Counts under 1k stay literal.
func workAbbreviateCount(_ count: Int) -> String {
  let n = Double(count)
  if count < 1_000 { return String(count) }
  if count < 1_000_000 {
    return formatWorkAbbreviation(n / 1_000, suffix: "k")
  }
  if count < 1_000_000_000 {
    return formatWorkAbbreviation(n / 1_000_000, suffix: "M")
  }
  return formatWorkAbbreviation(n / 1_000_000_000, suffix: "B")
}

private func formatWorkAbbreviation(_ value: Double, suffix: String) -> String {
  // Drop trailing ".0" so "1.0k" reads as "1k" while keeping "1.1k", "19.2k".
  let rounded = (value * 10).rounded() / 10
  if rounded.truncatingRemainder(dividingBy: 1) == 0 {
    return "\(Int(rounded))\(suffix)"
  }
  return String(format: "%.1f%@", rounded, suffix)
}

func workReasoningChipLabel(_ effort: String?) -> String? {
  guard let effort else { return nil }
  let lower = effort.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  guard !lower.isEmpty else { return nil }
  switch lower {
  case "minimal": return "MIN"
  case "low": return "LOW"
  case "medium": return "MED"
  case "high": return "HI"
  case "xhigh", "extra-high", "extra_high", "extra high": return "XH"
  case "max": return "MAX"
  case "ultra", "ultracode": return "ULTRA"
  default: return String(lower.prefix(3)).uppercased()
  }
}

func workReasoningEffortDisplayName(_ effort: String) -> String {
  switch effort.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
  case "minimal": return "Minimal"
  case "low": return "Light"
  case "medium": return "Medium"
  case "high": return "High"
  case "xhigh", "extra-high", "extra_high", "extra high": return "Extra High"
  case "max": return "Max"
  case "ultra": return "Ultra"
  case "ultracode": return "Ultracode"
  default: return effort.capitalized
  }
}

func workChatComposerSupportsFastMode(_ summary: AgentChatSessionSummary) -> Bool {
  workComposerFastModeSupported(
    modelId: summary.modelId ?? summary.model,
    provider: summary.provider,
    effectiveFastMode: summary.effectiveFastMode,
    fallbackRefs: [summary.modelId, summary.model]
  )
}

/// Whether a model (by raw id + provider family) can use the "fast" service
/// tier. Shared by the in-session and new-chat composers so launch payloads
/// agree with the model picker.
func workComposerSupportsFastMode(modelId: String, provider: String) -> Bool {
  workComposerFastModeSupported(
    modelId: modelId,
    provider: provider,
    effectiveFastMode: false,
    fallbackRefs: [modelId]
  )
}

private func workComposerFastModeSupported(
  modelId: String,
  provider: String,
  effectiveFastMode: Bool,
  fallbackRefs: [String?]
) -> Bool {
  if effectiveFastMode { return true }
  return WorkComposerFastModeCapabilityCache.shared.supportsFastMode(
    modelId: modelId,
    provider: provider,
    fallbackRefs: fallbackRefs
  )
}

private final class WorkComposerFastModeCapabilityCache {
  static let shared = WorkComposerFastModeCapabilityCache()

  private let lock = NSLock()
  private var cachedValues: [String: Bool] = [:]

  func supportsFastMode(modelId: String, provider: String, fallbackRefs: [String?]) -> Bool {
    let trimmedModelId = modelId.trimmingCharacters(in: .whitespacesAndNewlines)
    let refsKey = fallbackRefs
      .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
      .filter { !$0.isEmpty }
      .joined(separator: ",")
    let key = "\(providerFamilyKey(provider))|\(trimmedModelId.lowercased())|\(refsKey)"

    lock.lock()
    if let cached = cachedValues[key] {
      lock.unlock()
      return cached
    }
    lock.unlock()

    let supported = workComposerModelOption(modelId: trimmedModelId, provider: provider)?
      .supportsServiceTier("fast") == true
      || workModelRefsLookFastCapable(fallbackRefs)

    lock.lock()
    cachedValues[key] = supported
    lock.unlock()
    return supported
  }
}

/// Resolve the catalog `WorkModelOption` for a raw model id, preferring the
/// model's own provider-family group before falling back to a global search.
func workComposerModelOption(modelId: String, provider: String) -> WorkModelOption? {
  let currentModelId = modelId.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !currentModelId.isEmpty else { return nil }
  let family = providerFamilyKey(provider)
  let groups = workModelCatalogGroups(currentModelId: currentModelId, currentProvider: provider)
  let familyGroups = groups.filter { $0.key == family }
  let searchGroups = familyGroups.isEmpty ? groups : familyGroups

  for group in searchGroups {
    for provider in group.providers {
      if let match = provider.models.first(where: { workModelIdsEquivalent($0.id, currentModelId) }) {
        return match
      }
    }
  }
  return nil
}

/// Hardcoded fallback for hosts that don't advertise service tiers yet: a small
/// allow-list of fast-capable model refs plus any "-fast" suffixed id.
private func workModelRefsLookFastCapable(_ rawRefs: [String?]) -> Bool {
  let refs = rawRefs
    .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
    .filter { !$0.isEmpty }
  let fastRefs: Set<String> = [
    "gpt-6.2-astra", "openai/gpt-6.2-astra",
    "gpt-6.2-sol", "openai/gpt-6.2-sol",
    "astra", "gpt-6-astra", "openai/gpt-6-astra",
    "sol", "gpt-6-sol", "openai/gpt-6-sol",
    "luna", "gpt-6-luna", "openai/gpt-6-luna",
    "gpt-5.6-sol", "openai/gpt-5.6-sol",
    "terra", "gpt-5.6-terra", "openai/gpt-5.6-terra",
    "gpt-5.6-luna", "openai/gpt-5.6-luna",
    "gpt-5.5", "gpt-5.5-codex", "openai/gpt-5.5", "openai/gpt-5.5-codex",
    "gpt-5.4", "gpt-5.4-codex", "openai/gpt-5.4", "openai/gpt-5.4-codex",
    "opencode/openai/gpt-5.4",
    "opus-5.5", "opus-5-5", "claude-opus-5-5", "anthropic/claude-opus-5-5",
    "anthropic/claude-opus-5-5-api", "opencode/anthropic/claude-opus-5-5",
    "claude-fable-5-2", "anthropic/claude-fable-5-2", "opencode/anthropic/claude-fable-5-2",
    "fable", "fable-5.1", "fable-5-1", "claude-fable-5-1", "anthropic/claude-fable-5-1",
    "opencode/anthropic/claude-fable-5-1",
    "claude-fable-5", "anthropic/claude-fable-5", "opencode/anthropic/claude-fable-5",
    "opus", "opus-5", "opus-5.0", "opus-5-0", "claude-opus-5",
    "anthropic/claude-opus-5", "anthropic/claude-opus-5-api", "opencode/anthropic/claude-opus-5",
    "opus-4-7", "claude-opus-4-7", "anthropic/claude-opus-4-7",
    "anthropic/claude-opus-4-7-api", "opencode/anthropic/claude-opus-4-7",
    "opencode/anthropic/opus",
    "opus-1m", "opus[1m]", "claude-opus-4-7-1m", "anthropic/claude-opus-4-7-1m",
    "opus-4.8", "opus-4-8", "claude-opus-4-8", "anthropic/claude-opus-4-8",
    "anthropic/claude-opus-4-8-api",
    "opencode/anthropic/claude-opus-4-8",
  ]
  return refs.contains { fastRefs.contains($0) || $0.hasSuffix("-fast") }
}

struct WorkComposerInputBanner: View {
  let title: String
  let message: String
  let icon: String
  let tint: Color

  var body: some View {
    HStack(alignment: .top, spacing: 10) {
      Image(systemName: icon)
        .font(.system(size: 15, weight: .semibold))
        .foregroundStyle(tint)
        .frame(width: 24, height: 24)
        .background(tint.opacity(0.12), in: Circle())

      VStack(alignment: .leading, spacing: 3) {
        Text(title)
          .font(.caption.weight(.semibold))
          .foregroundStyle(ADEColor.textPrimary)
        Text(message)
          .font(.caption2)
          .foregroundStyle(ADEColor.textSecondary)
          .lineLimit(2)
      }

      Spacer(minLength: 0)
    }
    .padding(10)
    .background(tint.opacity(0.08), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .stroke(tint.opacity(0.18), lineWidth: 0.8)
    )
    .accessibilityElement(children: .combine)
    .accessibilityLabel("\(title). \(message)")
  }
}

/// The composer's access/model controls, shared verbatim by the
/// in-session composer (`WorkComposerChipStrip`) and the new-chat composer
/// (`WorkNewChatComposerBar`) so the two surfaces stay visually and
/// behaviorally identical: a permission/access control (a single tone-dot
/// dropdown at every width, so iPad and landscape match the phone) and a model
/// pill.
struct WorkComposerControlsRow: View {
  let provider: String
  let modelDisplayName: String
  /// The upstream maker's key for the model mark. Nil falls back to `provider`,
  /// which is the right answer for every direct (non-gateway) harness.
  var modelBrandKey: String? = nil
  /// When the composer runs on a saved Custom harness, its own mark and accent
  /// replace the provider mark — the desktop composer shows the preset, not
  /// the harness, for the same selection. One optional value so "a preset is
  /// selected" cannot disagree with "the preset has a mark".
  var preset: SyncMachineInventoryPreset? = nil
  let reasoningEffort: String
  let currentMode: String
  let modeOptions: [WorkRuntimeModeOption]
  let modeLabel: String
  let fastModeEnabled: Bool
  /// False when the account forbids Fast. The bolt then draws muted with a
  /// slash, instead of the amber "on" glyph; the picker hides the toggle.
  var fastModeAllowed: Bool = true
  let onOpenModelPicker: (() -> Void)?
  let onSelectMode: ((String) -> Void)?
  /// False when the access mode is not known yet (a chat on another machine
  /// before its summary arrives): no dot beats a wrong one.
  var showsAccessControl: Bool = true

  /// The model pill's small marks (effort, Fast, the chevron) grow with its
  /// name, up to the composer's cap.
  @ScaledMetric(relativeTo: .caption) private var markSize: CGFloat = 10
  @ScaledMetric(relativeTo: .caption) private var chevronSize: CGFloat = 9
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    HStack(spacing: 8) {
      if showsAccessControl {
        accessControl
      }
      modelPill
    }
  }

  @ViewBuilder
  private var accessControl: some View {
    let tint = workRuntimeModeTint(provider: provider, mode: currentMode)

    if modeOptions.isEmpty || onSelectMode == nil {
      // Nothing to pick from (a side chat, a chat whose summary has not
      // arrived, an account that cannot write the setting). The dot alone
      // would leave the mode readable only by its color, so this state keeps
      // the name beside it.
      accessLabelPill(tint: tint, label: modeLabel)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Access mode: \(modeLabel)")
    } else {
      ADEMenu {
        Picker("Access mode", selection: Binding(
          get: { currentMode },
          set: { onSelectMode?($0) }
        )) {
          ForEach(modeOptions) { option in
            Text(option.title).tag(option.id)
          }
        }
      } label: {
        accessDotButton(tint: tint)
      }
      .accessibilityLabel("Access mode: \(modeLabel). Tap to change.")
    }
  }

  /// Read-only access state: the tier dot plus its name in the same capsule
  /// the dot button uses, so a sighted user who cannot tell the colors apart
  /// can still read the mode.
  private func accessLabelPill(tint: Color, label: String) -> some View {
    HStack(spacing: 6) {
      Circle()
        .fill(tint)
        .frame(width: 6, height: 6)
      Text(label)
        .font(.caption.weight(.semibold))
        .foregroundStyle(ADEColor.textPrimary)
        .lineLimit(1)
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 5)
    .background(ADEColor.surfaceBackground.opacity(0.38), in: Capsule(style: .continuous))
    .overlay(
      Capsule(style: .continuous)
        .stroke(ADEColor.border.opacity(0.24), lineWidth: 0.5)
    )
  }

  /// Compact ~1.5rem square showing just the tone dot, mirroring the desktop
  /// collapsed permission control. The dot's color encodes the safety tier via
  /// `workRuntimeModeTint`.
  private func accessDotButton(tint: Color) -> some View {
    Circle()
      .fill(tint)
      .frame(width: 8, height: 8)
      .frame(width: 28, height: 28)
      .background(ADEColor.surfaceBackground.opacity(0.38), in: Capsule(style: .continuous))
      .overlay(
        Capsule(style: .continuous)
          .stroke(ADEColor.border.opacity(0.24), lineWidth: 0.5)
      )
      .contentShape(Rectangle())
  }

  @ViewBuilder
  private var modelPill: some View {
    let reasoning = reasoningEffort.trimmingCharacters(in: .whitespacesAndNewlines)
    let reasoningLabel = workReasoningChipLabel(reasoning)
    // The largest text sizes: the name wraps instead of being cut, and the
    // capsule becomes a rounded box around its lines.
    let large = dynamicTypeSize.isAccessibilitySize
    let shape = RoundedRectangle(cornerRadius: large ? 12 : 999, style: .continuous)
    Button {
      onOpenModelPicker?()
    } label: {
      HStack(spacing: 6) {
        if let preset {
          WorkHarnessPresetMark(logo: preset.logo, accentColor: preset.accentColor, size: 16)
        } else {
          WorkProviderLogo(
            provider: modelBrandKey ?? provider,
            fallbackSymbol: providerIcon(modelBrandKey ?? provider),
            tint: providerTint(modelBrandKey ?? provider),
            size: 16
          )
        }
        Text(modelDisplayName)
          .font(.caption.weight(.semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .lineLimit(large ? 3 : 1)
          .truncationMode(.tail)
          .fixedSize(horizontal: false, vertical: large)
        if let reasoningLabel {
          Text("·")
            .font(.caption2)
            .foregroundStyle(ADEColor.textMuted.opacity(0.5))
          // Short ("High"): the model name gives way first.
          Text(reasoningLabel)
            .font(.system(size: markSize, weight: .medium))
            .foregroundStyle(ADEColor.textMuted)
            .lineLimit(1)
            .fixedSize()
        }
        if fastModeEnabled {
          Image(systemName: "bolt.fill")
            .font(.system(size: markSize, weight: .bold))
            .foregroundStyle(ADEColor.warning)
        } else if !fastModeAllowed {
          // Locked for this account: a muted, slashed bolt. No text, no banner.
          Image(systemName: "bolt.slash.fill")
            .font(.system(size: markSize, weight: .semibold))
            .foregroundStyle(ADEColor.textMuted.opacity(0.45))
        }
        Image(systemName: "chevron.down")
          .font(.system(size: chevronSize, weight: .bold))
          .foregroundStyle(ADEColor.textMuted)
      }
      .padding(.horizontal, 8)
      .padding(.vertical, 5)
      .background(Color.clear, in: shape)
      .overlay(shape.stroke(ADEColor.border.opacity(0.22), lineWidth: 0.5))
    }
    .buttonStyle(.plain)
    .disabled(onOpenModelPicker == nil)
    .accessibilityLabel("Model: \(modelDisplayName)\(reasoning.isEmpty ? "" : ", reasoning \(reasoning)"). Tap to switch.")
  }
}

/// The composer's held-settings chip. Mirrors desktop
/// (apps/desktop/src/shared/chatTurnStatus.ts): an effort the running work has
/// not taken yet reads "High → Medium" (desktop's
/// `reasoningEffortChangeShortLabel`); other held settings are named as in
/// `pendingSettingsAfterBackgroundShortLabel`. Effort is left out of that list
/// when the host sends `reasoningEffortChange`; a host that predates it only
/// lists effort there. Nil when nothing waits.
func workPendingSettingsChip(
  effortChange: AgentChatReasoningEffortChange?,
  heldSettings: [String]?
) -> WorkPendingSettingsChipModel? {
  let effort = effortChange.map { change -> (label: String, spoken: String) in
    let current = workEffortChangeName(change.current)
    let next = workEffortChangeName(change.next)
    let when = change.appliesAfter == "background" ? "after background work finishes" : "on the next turn"
    return ("\(current) → \(next)", "Effort \(current) now. \(next) starts \(when).")
  }
  let held = workPendingSettingsAfterBackgroundShortLabel(
    effortChange == nil ? heldSettings : heldSettings?.filter { $0 != "reasoningEffort" }
  ).map { ($0, "\($0). Applies after background work finishes.") }
  let parts = [effort, held].compactMap { $0 }
  guard !parts.isEmpty else { return nil }
  return WorkPendingSettingsChipModel(
    label: parts.map(\.0).joined(separator: " · "),
    spoken: parts.map(\.1).joined(separator: " ")
  )
}

/// What the held-settings chip shows, and what VoiceOver reads for it.
struct WorkPendingSettingsChipModel: Equatable {
  let label: String
  let spoken: String
}

private func workEffortChangeName(_ effort: String?) -> String {
  guard let effort, !effort.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return "Default" }
  return workReasoningEffortDisplayName(effort)
}

/// Mirrors desktop `pendingSettingsAfterBackgroundShortLabel`
/// (apps/desktop/src/shared/chatTurnStatus.ts): one held setting is named,
/// several read "Settings pending". Nil when nothing waits.
func workPendingSettingsAfterBackgroundShortLabel(_ settings: [String]?) -> String? {
  guard let settings, !settings.isEmpty else { return nil }
  guard settings.count == 1 else { return "Settings pending" }
  switch settings[0] {
  case "reasoningEffort": return "Effort pending"
  case "fastMode": return "Fast mode pending"
  default: return "Setting pending"
  }
}

/// A setting change the host holds until the chat's background work ends
/// (desktop's "Effort pending" composer chip). Read-only status that floats
/// just above the prompt box in the Compact first pill's style, so the narrow
/// control strip never scrolls it out of view.
struct WorkPendingSettingsChip: View {
  let model: WorkPendingSettingsChipModel

  var body: some View {
    HStack(spacing: 6) {
      Image(systemName: "clock")
        .font(.system(size: 10, weight: .bold))
      Text(model.label)
        .font(.caption2.weight(.semibold))
        .lineLimit(1)
    }
    .foregroundStyle(ADEColor.textSecondary)
    .padding(.horizontal, 10)
    .padding(.vertical, 6)
    .workChatGlass(in: Capsule(style: .continuous))
    .overlay(
      Capsule(style: .continuous)
        .stroke(ADEColor.textSecondary.opacity(0.22), lineWidth: 0.75)
    )
    .padding(.bottom, 8)
    .accessibilityElement(children: .combine)
    .accessibilityLabel(model.spoken)
    .accessibilityIdentifier("Work.Chat.Composer.PendingSettingsChip")
  }
}

/// "A newer version is out: Fable 5.2." above the prompt box (ADE-300), the
/// twin of the desktop's `ModelUpgradeStrip`: the provider sign-in strip's
/// shape (`providerSignInSlot.css`), a tab on the box in the newer model's
/// tint, with Switch and ×. Only a suggestion: ADE never changes the model
/// itself.
struct WorkModelUpgradeStrip: View {
  let upgrade: WorkModelUpgrade
  var isBusy = false
  let onSwitch: () -> Void
  let onDismiss: () -> Void

  /// The strip's height, as the desktop's sign-in strip.
  static let height: CGFloat = 34

  private var tint: Color { providerTint(upgrade.brand) }

  var body: some View {
    HStack(spacing: 8) {
      WorkProviderBareLogo(
        provider: upgrade.brand,
        fallbackSymbol: providerIcon(upgrade.brand),
        tint: tint,
        size: 14
      )
      .accessibilityHidden(true)
      // Narrow: "Fable 5.2 is out".
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 0) {
          Text("A newer version is out: ").foregroundStyle(ADEColor.textSecondary)
          Text(upgrade.toName).fontWeight(.semibold).foregroundStyle(ADEColor.textPrimary)
          Text(".").foregroundStyle(ADEColor.textSecondary)
        }
        Text("\(upgrade.toName) is out")
          .foregroundStyle(ADEColor.textSecondary)
          .truncationMode(.tail)
      }
      .font(.caption)
      .lineLimit(1)
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityElement(children: .combine)
      Button(action: onSwitch) {
        Text("Switch")
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(ADEColor.textPrimary)
          .padding(.horizontal, 10)
          .frame(height: 24)
          .background(ADEKit.track, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .disabled(isBusy)
      .opacity(isBusy ? 0.6 : 1)
      .accessibilityLabel("Switch to \(upgrade.toName)")
      .accessibilityIdentifier("Work.Composer.ModelUpgrade.Switch")
      Button(action: onDismiss) {
        Image(systemName: "xmark")
          .font(.system(size: 10, weight: .bold))
          .foregroundStyle(ADEColor.textMuted)
          .frame(width: 24, height: 24)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Keep \(upgrade.fromName)")
      .accessibilityIdentifier("Work.Composer.ModelUpgrade.Dismiss")
    }
    .padding(.leading, 10)
    .padding(.trailing, 4)
    .frame(height: Self.height)
    .modifier(WorkComposerTabSurface(tint: tint))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("Work.Composer.ModelUpgrade")
  }
}

/// A strip above the prompt box drawn as a tab on it (the desktop's
/// `[data-composer-above-slot] .ade-psi-strip`): inset from the box's sides,
/// rounded at the top, open at the bottom where it meets the box, the
/// composer's glass with the tint mixed in and a tinted edge.
struct WorkComposerTabSurface: ViewModifier {
  let tint: Color

  private var shape: UnevenRoundedRectangle {
    UnevenRoundedRectangle(topLeadingRadius: 12, topTrailingRadius: 12, style: .continuous)
  }

  func body(content: Content) -> some View {
    content
      .background(tint.opacity(0.07), in: shape)
      .workChatGlass(in: shape)
      .overlay(WorkComposerTabEdge().stroke(tint.opacity(0.24), lineWidth: 0.75))
  }
}

/// The tab's edge: both sides and the rounded top, none along the bottom.
struct WorkComposerTabEdge: Shape {
  var radius: CGFloat = 12

  func path(in rect: CGRect) -> Path {
    var path = Path()
    let r = min(radius, rect.height, rect.width / 2)
    path.move(to: CGPoint(x: rect.minX, y: rect.maxY))
    path.addLine(to: CGPoint(x: rect.minX, y: rect.minY + r))
    path.addArc(center: CGPoint(x: rect.minX + r, y: rect.minY + r), radius: r, startAngle: .degrees(180), endAngle: .degrees(270), clockwise: false)
    path.addLine(to: CGPoint(x: rect.maxX - r, y: rect.minY))
    path.addArc(center: CGPoint(x: rect.maxX - r, y: rect.minY + r), radius: r, startAngle: .degrees(270), endAngle: .degrees(0), clockwise: false)
    path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
    return path
  }
}

/// Compact horizontal strip matching the desktop composer toolbar: small
/// single-line pills for access, model, pending status chips,
/// and nothing else. Reasoning is summarized in the model chip and changed
/// through the full model picker.
struct WorkComposerChipStrip: View {
  let chatSummary: WorkChatSummaryRenderContext
  let settingsMutationInFlight: Bool
  let codexFastModeOverride: Bool?
  let onOpenModelPicker: (() -> Void)?
  let onSelectRuntimeMode: ((String) -> Void)?

  var body: some View {
    // Its own width when it fits, so the controls after it (the computer
    // tag) get the free room on a wide composer. When narrow (or at a large
    // text size) the model name ends in "…" instead of scrolling out of view.
    ViewThatFits(in: .horizontal) {
      chips.fixedSize(horizontal: true, vertical: false)
      chips
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .disabled(settingsMutationInFlight)
    .opacity(settingsMutationInFlight ? 0.72 : 1)
  }

  private var chips: some View {
    HStack(spacing: 8) {
      if chatSummary.isAvailable {
        let currentMode = chatSummary.runtimeMode
        WorkComposerControlsRow(
          provider: chatSummary.provider,
          modelDisplayName: chatSummary.modelLabel,
          modelBrandKey: WorkModelMentionDirectory.shared.entry(for: chatSummary.model)?.brandKey,
          reasoningEffort: chatSummary.reasoningEffort,
          currentMode: currentMode,
          modeOptions: workRuntimeModeOptions(provider: chatSummary.provider),
          modeLabel: workRuntimeModeLabel(provider: chatSummary.provider, mode: currentMode),
          fastModeEnabled: codexFastModeOverride ?? chatSummary.effectiveFastMode,
          fastModeAllowed: chatSummary.fastModeAllowed,
          onOpenModelPicker: onOpenModelPicker,
          onSelectMode: onSelectRuntimeMode,
          showsAccessControl: chatSummary.accessModeKnown
        )
      }
    }
    .padding(.horizontal, 2)
  }
}

/// The strip only ever renders messages the user explicitly queued — an
/// atomically dispatched send never produces a staged row — so it no longer
/// hides behind an accordion. Each queued message is one glass row with a
/// "Sends next" / "Queued" tag and its actions.
struct WorkQueuedSteerStrip: View {
  let steers: [WorkPendingSteerModel]
  @Binding var drafts: [String: String]
  let busy: Bool
  let isLive: Bool
  /// The provider's active-turn delivery table, so the detail sheet can name
  /// every option — including the ones this provider cannot do.
  let capability: WorkActiveSendCapability
  /// Drives the queued card's live indicator: a message waiting behind a
  /// running turn breathes, one waiting on an idle session sits still.
  let turnActive: Bool
  let onCancel: @MainActor (String) async -> Void
  let onSaveEdit: @MainActor (String, String) async -> Void
  let onDispatchInline: (@MainActor (String) async -> Void)?
  let onDispatchInterrupt: (@MainActor (String) async -> Void)?
  /// Moves a staged message to a position; nil when the queue cannot be
  /// reordered. Offered as a long-press menu and as VoiceOver actions.
  var onMove: (@MainActor (String, Int) async -> Void)? = nil

  // Cancel haptic token: bumped each time a row's cancel lands so the
  // whole strip can drive a single sensoryFeedback modifier.
  @State private var cancelHapticToken: Int = 0

  var body: some View {
    // No frame or header around the rows: each queued message is its own glass
    // row, the same quiet list desktop draws above its composer.
    VStack(alignment: .leading, spacing: 4) {
      ForEach(Array(steers.enumerated()), id: \.element.id) { index, steer in
        queuedRow(steer, statusLabel: index == 0 ? "Sends next" : "Queued")
          .modifier(WorkQueuedSteerReorderModifier(
            index: index,
            count: steers.count,
            // Hidden while the host is offline or another row action runs,
            // like the row's own buttons.
            move: isLive && !busy ? onMove.map { move in { toIndex in await move(steer.id, toIndex) } } : nil
          ))
      }
      // The one reason the tags cannot give, as on desktop: why a message waits.
      if let queueLimitNote {
        Text(queueLimitNote)
          .font(.caption2)
          .foregroundStyle(ADEColor.textMuted)
          .padding(.horizontal, 4)
      }
    }
    .accessibilityLabel(steers.count == 1 ? "1 queued message" : "\(steers.count) queued messages")
    .accessibilityIdentifier("Work.Chat.StagedStrip")
    .sensoryFeedback(.impact(weight: .light), trigger: cancelHapticToken)
    .accessibilityElement(children: .contain)
  }

  private var queueLimitNote: String? {
    if capability.modes.allSatisfy({ $0 == .queue }) {
      return "\(capability.agentLabel) cannot take a message mid-turn, so \(steers.count == 1 ? "it sends" : "they send") when the turn ends."
    }
    guard onDispatchInline != nil else { return nil }
    return steers.lazy.compactMap { steer in
      capability.inlineAttachmentBlockReason(attachmentTypes: (steer.attachments ?? []).map(\.type))
    }.first
  }

  private func queuedRow(_ steer: WorkPendingSteerModel, statusLabel: String) -> some View {
        WorkQueuedSteerRow(
          steer: steer,
          statusLabel: statusLabel,
          capability: capability,
          draft: Binding(
            get: { drafts[steer.id] ?? steer.text },
            set: { drafts[steer.id] = $0 }
          ),
          isEditing: drafts[steer.id] != nil,
          busy: busy,
          isLive: isLive,
          turnActive: turnActive,
          onBeginEdit: { drafts[steer.id] = steer.text },
          onCancelEdit: { drafts.removeValue(forKey: steer.id) },
          onCancel: {
            cancelHapticToken &+= 1
            await onCancel(steer.id)
          },
          onSave: { text in await onSaveEdit(steer.id, text) },
          // A row the live turn cannot take (Cursor with attachments) is not
          // offered "Send now": pressing it could only re-queue the message.
          onDispatchInline: capability.inlineAttachmentBlockReason(
            attachmentTypes: (steer.attachments ?? []).map(\.type)
          ) != nil ? nil : onDispatchInline.map { dispatch in
            { await dispatch(steer.id) }
          },
          onDispatchInterrupt: onDispatchInterrupt.map { dispatch in
            { await dispatch(steer.id) }
          }
        )
  }

}

/// Reorder for one staged row: a long-press menu (Send first / Move up / Move
/// down / Send last) and the same moves as VoiceOver actions. Desktop drags a
/// handle; on a phone the row's tap already opens its detail sheet, so the
/// moves live behind a long press instead of a second gesture on the card.
private struct WorkQueuedSteerReorderModifier: ViewModifier {
  let index: Int
  let count: Int
  let move: (@MainActor (Int) async -> Void)?

  func body(content: Content) -> some View {
    if let move, count > 1 {
      content
        .adeContextMenu {
          if index > 0 {
            Button { Task { await move(0) } } label: { Label("Send first", systemImage: "arrow.up.to.line") }
            Button { Task { await move(index - 1) } } label: { Label("Move up", systemImage: "arrow.up") }
          }
          if index < count - 1 {
            Button { Task { await move(index + 1) } } label: { Label("Move down", systemImage: "arrow.down") }
            Button { Task { await move(count - 1) } } label: { Label("Send last", systemImage: "arrow.down.to.line") }
          }
        }
        .accessibilityAction(named: "Move up") {
          guard index > 0 else { return }
          Task { await move(index - 1) }
        }
        .accessibilityAction(named: "Move down") {
          guard index < count - 1 else { return }
          Task { await move(index + 1) }
        }
    } else {
      content
    }
  }
}

/// Clock glyph that breathes while a turn is running, so a queued message reads
/// as waiting rather than stuck. Still under Reduce Motion, where the glyph is
/// simply drawn at full strength.
private struct WorkQueuedSteerWaitingGlyph: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  let waiting: Bool

  @State private var pulsing = false

  var body: some View {
    Image(systemName: "clock")
      .font(.system(size: 13, weight: .semibold))
      .foregroundStyle(ADEColor.accent)
      .opacity(animates && pulsing ? 0.4 : 1)
      .animation(ADEMotion.pulse(reduceMotion: reduceMotion), value: pulsing)
      .onAppear { pulsing = animates }
      .onChange(of: animates) { _, isAnimating in pulsing = isAnimating }
      .accessibilityHidden(true)
  }

  private var animates: Bool { waiting && !reduceMotion }
}

struct WorkQueuedSteerRow: View {
  let steer: WorkPendingSteerModel
  /// Where the message stands in the queue ("Sends next", "Queued").
  let statusLabel: String
  let capability: WorkActiveSendCapability
  @Binding var draft: String
  let isEditing: Bool
  let busy: Bool
  let isLive: Bool
  let turnActive: Bool
  let onBeginEdit: () -> Void
  let onCancelEdit: () -> Void
  let onCancel: @MainActor () async -> Void
  let onSave: @MainActor (String) async -> Void
  let onDispatchInline: (@MainActor () async -> Void)?
  let onDispatchInterrupt: (@MainActor () async -> Void)?

  @StateObject private var dictationCoordinator = DictationInsertionCoordinator()
  @State private var isDictating = false
  @State private var showingDetail = false
  private var dictationTargetId: String {
    "work-steer:\(steer.id)"
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if isEditing {
        TextField("Queued message", text: $draft, axis: .vertical)
          .lineLimit(1...5)
          .adePromptInputTraits()
          .adeInsetField(cornerRadius: 12, padding: 10)
          .disabled(busy || !isLive)

        HStack(spacing: 8) {
          if !isDictating {
            DictationRawUndoChip(coordinator: dictationCoordinator, draft: $draft)
          }

          DictationMicButton(
            draft: $draft,
            coordinator: dictationCoordinator,
            targetId: dictationTargetId,
            onRecordingChange: { isDictating = $0 }
          )
          .frame(maxWidth: isDictating ? .infinity : nil)

          if !isDictating {
            Spacer(minLength: 0)
            Button("Cancel edit", action: onCancelEdit)
              .buttonStyle(.glass)
              .tint(ADEColor.textSecondary)
              .controlSize(.small)
              .disabled(busy)

            Button("Save") {
              let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
              guard !trimmed.isEmpty else { return }
              Task { await onSave(trimmed) }
            }
            .buttonStyle(.glassProminent)
            .tint(ADEColor.accent)
            .controlSize(.small)
            .disabled(busy || !isLive || draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
          }
        }
      } else {
        // One compact card, no accordion: waiting glyph, a single truncated line
        // of the message with its disposition beneath it, and the four actions
        // as icon-only buttons. Icon-only is the fix for mid-word label wrapping
        // ("Inter-rupt") that the old titleAndIcon chips hit in this
        // non-scrolling HStack; the tap targets stay 44pt tall regardless.
        HStack(spacing: 8) {
          // The summary is the tap target for the detail sheet — the icon
          // buttons keep their own. A truncated line and four unlabelled
          // glyphs are not enough to read a staged message or its options.
          Button {
            showingDetail = true
          } label: {
            HStack(spacing: 8) {
              WorkQueuedSteerWaitingGlyph(waiting: turnActive)

              Text(steer.text)
                .font(.system(size: 13.5))
                .foregroundStyle(ADEColor.textPrimary)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(maxWidth: .infinity, alignment: .leading)

              Text(statusLabel)
                .font(.caption2.weight(.medium))
                .foregroundStyle(ADEColor.textMuted)
                .lineLimit(1)
                .fixedSize()
                .padding(.horizontal, 7)
                .padding(.vertical, 2)
                .background(ADEColor.textPrimary.opacity(0.06), in: Capsule(style: .continuous))
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel("Queued message, \(statusLabel): \(steer.text). \(dispositionText)")
          .accessibilityHint("Opens the full message and its send options")
          .accessibilityIdentifier("Work.Chat.StagedStrip.Open")

          HStack(spacing: 0) {
            if let onDispatchInline {
              steerActionButton(
                systemImage: "paperplane.fill",
                tint: ADEColor.accent,
                label: "Send now",
                hint: "Fold this message into the active turn",
                identifier: "Work.Chat.StagedStrip.SendNow"
              ) {
                await onDispatchInline()
              }
            }

            if let onDispatchInterrupt {
              steerActionButton(
                systemImage: "bolt.fill",
                tint: ADEColor.warning,
                label: "Interrupt",
                hint: "Stop the current turn and run this instead",
                identifier: "Work.Chat.StagedStrip.Interrupt"
              ) {
                await onDispatchInterrupt()
              }
            }

            steerActionButton(
              systemImage: "pencil",
              tint: ADEColor.textSecondary,
              label: "Edit",
              hint: nil,
              identifier: "Work.Chat.StagedStrip.Edit"
            ) {
              onBeginEdit()
            }

            steerActionButton(
              systemImage: "xmark",
              tint: ADEColor.danger,
              label: "Cancel queued message",
              hint: nil,
              identifier: "Work.Chat.StagedStrip.Cancel"
            ) {
              await onCancel()
            }
          }
        }
      }
    }
    .padding(.horizontal, 10)
    .padding(.vertical, isEditing ? 10 : 2)
    // Floats over the thread, so each row carries its own glass to stay legible.
    .workChatGlass(in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .accessibilityElement(children: .contain)
    .sheet(isPresented: $showingDetail) {
      WorkQueuedSteerDetailSheet(
        steer: steer,
        capability: capability,
        turnActive: turnActive,
        isLive: isLive,
        busy: busy,
        onDispatchInline: onDispatchInline,
        onDispatchInterrupt: onDispatchInterrupt,
        onBeginEdit: onBeginEdit,
        onCancel: onCancel
      )
    }
  }

  /// Says what happens next, not when it was typed: a queued message's
  /// timestamp is always "a moment ago" and carried no information.
  private var dispositionText: String {
    workQueuedSteerDisposition(
      capability: capability,
      turnActive: turnActive,
      inlineBlockedReason: capability.inlineAttachmentBlockReason(
        attachmentTypes: (steer.attachments ?? []).map(\.type)
      )
    ).shortText
  }

  // Icon-only tap target with an accessibility label so the row's actions stay
  // compact and never wrap their titles. The glyph is small; the touch area is
  // a full 44pt tall via contentShape.
  @ViewBuilder
  private func steerActionButton(
    systemImage: String,
    tint: Color,
    label: String,
    hint: String?,
    identifier: String,
    action: @escaping @MainActor () async -> Void
  ) -> some View {
    Button {
      Task { await action() }
    } label: {
      Image(systemName: systemImage)
        .font(.system(size: 13.5, weight: .semibold))
        .foregroundStyle(tint)
        .frame(width: 38, height: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .disabled(busy || !isLive)
    .accessibilityLabel(label)
    .accessibilityHint(hint ?? "")
    .accessibilityIdentifier(identifier)
  }
}

/// Whether an option preview should render as a fixed-column monospace block
/// rather than markdown. True when the text contains ASCII box-drawing or
/// wireframe glyphs (│┌┐└┘├┤┼─ ╭╮╰╯ ●○◉◯ ▢▣ etc.) or repeated indentation
/// whose alignment matters.
/// Mirrors the desktop redesign's wireframe detection on the question card.
/// NOTE: assistant chat messages do NOT use this — they classify through the
/// markdown-aware `workAssistantMessageUsesMonospacedPreview` instead.
func workPreviewIsWireframe(_ text: String) -> Bool {
  if text.contains(where: { workWireframeGlyphs.contains($0) }) {
    return true
  }
  let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
  guard lines.count >= 2 else { return false }
  let alignedColumnLines = lines.filter { workLineHasAlignedColumnGap($0) }
  return alignedColumnLines.count >= 2
}

/// Natural height of the question card's scrollable body, used to fit the
/// internal ScrollView to its content up to the height-budget-derived cap.
private struct WorkQuestionBodyHeightKey: PreferenceKey {
  static var defaultValue: CGFloat = 0
  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
    value = max(value, nextValue())
  }
}

/// Measured height of the card's non-scrolling chrome (provider row + tab strip
/// above, freeform field + action footer below). Subtracted from the card's
/// height budget so the scroll region — not the Send button — absorbs the
/// overflow. Without this the footer got pushed off-screen behind the keyboard
/// on long option lists and the card could not be submitted at all.
private struct WorkQuestionTopChromeHeightKey: PreferenceKey {
  static var defaultValue: CGFloat = 0
  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
    value = max(value, nextValue())
  }
}

private struct WorkQuestionBottomChromeHeightKey: PreferenceKey {
  static var defaultValue: CGFloat = 0
  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
    value = max(value, nextValue())
  }
}

private struct WorkPendingCardContentHeightKey: PreferenceKey {
  static var defaultValue: CGFloat = 0
  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
    value = max(value, nextValue())
  }
}

/// Caps a pending-input card at the chat surface's height budget, scrolling the
/// overflow rather than growing. A gate that outgrows its budget used to push
/// the composer off the bottom of the screen, which made it unanswerable — the
/// card must never be able to claim more than its share of the page.
///
/// Short cards are unaffected: the content is measured and the frame follows it
/// exactly, so there is no dead space and no scroll indicator until the cap is
/// actually hit. `WorkStructuredQuestionCard` does its own budgeting (it needs
/// to keep its footer pinned outside the scroll region) and is not wrapped.
struct WorkPendingInputHeightBoundedCard<Content: View>: View {
  /// Placeholder height for the frames before the content reports its own.
  ///
  /// Sits below the cards it wraps rather than above them: the plan and approval
  /// strips render around 34pt, a permission card 126-360pt, a model-selection
  /// card 185pt+. So this usually under-guesses and the card grows into place —
  /// which is the better direction to be wrong in, because `composerInset` is
  /// fixed-size, and a card that starts at the full budget (~434pt on a typical
  /// iPhone) visibly shoves the transcript up and then drags it back down.
  private static var unmeasuredHeightGuess: CGFloat { 120 }

  let maxHeight: CGFloat
  @ViewBuilder var content: Content

  @State private var measuredHeight: CGFloat?

  var body: some View {
    if maxHeight <= 0 {
      content
    } else {
      ScrollView {
        content
          .background(
            GeometryReader { geo in
              Color.clear.preference(
                key: WorkPendingCardContentHeightKey.self,
                value: geo.size.height
              )
            }
          )
      }
      .frame(height: max(1, min(measuredHeight ?? Self.unmeasuredHeightGuess, maxHeight)))
      .scrollBounceBehavior(.basedOnSize)
      .scrollDismissesKeyboard(.interactively)
      .onPreferenceChange(WorkPendingCardContentHeightKey.self) { height in
        guard height > 0 else { return }
        guard let measured = measuredHeight else {
          measuredHeight = height
          return
        }
        if abs(measured - height) > 0.5 {
          measuredHeight = height
        }
      }
    }
  }
}

struct WorkStructuredQuestionCard: View {
  let question: WorkPendingQuestionModel
  let busy: Bool
  /// Tap-to-submit is only used for single-question single-select with options
  /// (the card invokes this directly from `optionRow`). Multi-question cards
  /// never call this — taps only update local state and submit via Send.
  ///
  /// Returns whether the answer was actually accepted. The card only discards
  /// the user's work when it was: a rejected send rolls the optimistic hide
  /// back and the card returns, and it must return with the answers still in it.
  let onSelectOption: @MainActor (WorkPendingQuestionOption, String?) async -> Bool
  /// Aggregate submit: one map from questionId -> answer value, plus the
  /// shared freeform response (single-question only). The session action
  /// forwards this as one `chat.respondToInput` call. Returns acceptance — see
  /// `onSelectOption`.
  let onSubmitAll: @MainActor ([String: AgentChatInputAnswerValue], String?) async -> Bool
  let onDecline: @MainActor () async -> Bool
  /// Throw the question away without answering it.
  ///
  /// Supplied only when the host marked the card `dismissible` — a card the
  /// provider is still waiting on has no local "never mind", and the host
  /// refuses one. Absent means no Dismiss button, which is also what every
  /// older host means.
  var onDismiss: (@MainActor () async -> Bool)? = nil
  var onFreeformFocusChange: ((Bool) -> Void)? = nil
  /// Provider to fall back on when the parsed question carries no `source`
  /// (legacy `structured_question` envelopes). Usually the session provider.
  var fallbackProvider: String? = nil
  /// Hard ceiling for the card's total laid-out height, computed from the space
  /// actually available (keyboard included). The card never exceeds it — the
  /// option list scrolls internally instead. 0 until measured.
  ///
  /// For the composer-anchored strip — the live path — this comes from
  /// `workPendingInputMaxHeight`, which budgets the whole chat surface and NOT
  /// the transcript viewport: the transcript shrinks as this card grows, so
  /// feeding its height back in created a runaway loop where the card ate the
  /// screen. The inline-in-transcript variant is the deliberate exception; it
  /// sits *inside* the transcript, so `workInlinePendingInputMaxHeight` budgets
  /// it from the viewport with no such feedback path.
  var maxCardHeight: CGFloat = 0
  /// Optional override for opening "What agents may do" (used by previews);
  /// defaults to presenting `CloudLimitsSheet` backed by `SyncService.shared`.
  var onOpenCloudLimits: (() -> Void)? = nil

  @State private var showingCloudLimits = false

  /// In a scout's chat the card is the scout's: its face and its name.
  @Environment(\.ctoBotAvatar) private var scoutAvatar
  @Environment(\.ctoLiveModel) private var scoutLive

  private var askerLine: String {
    if scoutAvatar != nil, let name = scoutLive?.name, !name.isEmpty { return "\(name) asks" }
    return question.providerHeaderVerb(fallbackProvider: fallbackProvider)
  }

  /// Resolved asking provider: the parsed question source, else the session
  /// fallback. Drives the header verb, logo, and per-provider accent.
  private var resolvedProvider: String? {
    if let source = question.source?.trimmingCharacters(in: .whitespacesAndNewlines), !source.isEmpty {
      return source
    }
    return fallbackProvider
  }

  private var providerAccent: Color { ADEColor.providerChatAccent(for: resolvedProvider) }

  @State private var currentPage: Int = 0
  @State private var singleQuestionFreeformText: String = ""
  @State private var selections: [String: Set<String>] = [:]
  @State private var freeformByQuestion: [String: String] = [:]
  @State private var expandedPreviews: Set<String> = []
  @State private var measuredBodyHeight: CGFloat? = nil
  /// Seeded with plausible defaults so the very first frame doesn't overshoot
  /// the budget before the preference measurements land.
  @State private var topChromeHeight: CGFloat = 26
  @State private var bottomChromeHeight: CGFloat = 40
  /// Gates autosave until the restore pass has run, so an empty first frame
  /// can't overwrite a stored draft with nothing.
  @State private var didRestoreDrafts = false
  @FocusState private var freeformFocused: Bool

  private var isPaged: Bool { question.questions.count > 1 }
  private var activeQuestion: WorkPendingQuestion {
    guard !question.questions.isEmpty else { return question.primary }
    let index = min(max(currentPage, 0), question.questions.count - 1)
    return question.questions[index]
  }

  /// Layout constants the height budget depends on. They are named rather than
  /// literal because the budget arithmetic below has to agree with the actual
  /// `adeGlassCard` padding and `VStack` spacing used in `body` — a silent
  /// disagreement re-opens the exact overflow this card exists to prevent, with
  /// no compile error and no symptom until a long option list appears.
  private static let cardPadding: CGFloat = 14
  private static let cardStackSpacing: CGFloat = 12

  /// Vertical space the card spends outside the scroll region: the glass card's
  /// padding top and bottom, plus the two stack gaps that flank the scroll view.
  private static var cardFixedInsets: CGFloat {
    cardPadding * 2 + cardStackSpacing * 2
  }

  /// Height the scroll region may occupy. When no budget has been measured yet
  /// we fall back to a conservative constant rather than "unbounded" so a slow
  /// first layout can't flash a full-screen card.
  private var bodyMaxHeight: CGFloat {
    let budget = maxCardHeight > 0 ? maxCardHeight : 320
    let chrome = topChromeHeight + bottomChromeHeight + Self.cardFixedInsets
    // Floor at 64pt — roughly one option row. On a small phone with the keyboard
    // up the fixed chrome alone can exceed the budget; collapsing the option
    // list to nothing would be worse than overflowing slightly, and the overflow
    // is absorbed by the transcript rather than by the footer (see
    // `pendingInputMaxHeight`).
    return max(64, budget - chrome)
  }

  /// Fit the scroll area to its content up to the cap: short lists render at
  /// their natural height (no scroll, exactly as before); longer lists cap and
  /// scroll internally. Falls back to the cap until the first measurement lands.
  private var resolvedBodyHeight: CGFloat {
    let cap = bodyMaxHeight
    guard let measured = measuredBodyHeight else { return cap }
    return max(1, min(measured, cap))
  }

  private func openCloudLimits() {
    if let onOpenCloudLimits {
      onOpenCloudLimits()
    } else {
      showingCloudLimits = true
    }
  }

  var body: some View {
    Group {
      if let cloudCard = question.cloudLaneApproval {
        WorkCloudLaneApprovalCard(
          card: cloudCard,
          askerLine: askerLine,
          resolvedProvider: resolvedProvider,
          providerAccent: providerAccent,
          busy: busy,
          onPick: { value in
            let option = activeQuestion.options.first { $0.value == value }
              ?? WorkPendingQuestionOption(label: value, value: value, description: nil)
            _ = await onSelectOption(option, nil)
          },
          onDecline: {
            _ = await onDecline()
          },
          onOpenLimits: openCloudLimits
        )
      } else {
        standardQuestionBody
      }
    }
    .sheet(isPresented: $showingCloudLimits) {
      CloudLimitsSheet(syncService: SyncService.shared ?? SyncService())
    }
  }

  private var standardQuestionBody: some View {
    VStack(alignment: .leading, spacing: Self.cardStackSpacing) {
      topChrome
        .background(chromeHeightReader(WorkQuestionTopChromeHeightKey.self))

      ScrollView {
        scrollableBody
          .background(
            GeometryReader { geo in
              Color.clear.preference(
                key: WorkQuestionBodyHeightKey.self,
                value: geo.size.height
              )
            }
          )
      }
      .frame(height: resolvedBodyHeight)
      .scrollBounceBehavior(.basedOnSize)
      // Dragging the option list down dismisses the keyboard, so a long typed
      // freeform answer never traps the user with no way back to the footer.
      .scrollDismissesKeyboard(.interactively)
      .onPreferenceChange(WorkQuestionBodyHeightKey.self) { height in
        guard let measured = measuredBodyHeight else {
          measuredBodyHeight = height
          return
        }
        if abs(measured - height) > 0.5 {
          measuredBodyHeight = height
        }
      }

      // Nothing to type and no footer: an empty row would still take its spacing.
      if !answersByTap {
        bottomChrome
          .background(chromeHeightReader(WorkQuestionBottomChromeHeightKey.self))
      }
      if question.isCloudApproval {
        Button {
          ADEHaptics.light()
          openCloudLimits()
        } label: {
          HStack(spacing: 4) {
            Image(systemName: "gearshape")
              .font(.caption2)
            Text("What agents may do")
              .font(.caption.weight(.medium))
          }
          .foregroundStyle(ADEColor.textSecondary)
        }
        .buttonStyle(.plain)
      }
    }
    .adeGlassCard(cornerRadius: 18, padding: Self.cardPadding)
    .overlay(
      RoundedRectangle(cornerRadius: 18, style: .continuous)
        .stroke(providerAccent.opacity(0.30), lineWidth: 1)
    )
    .onPreferenceChange(WorkQuestionTopChromeHeightKey.self) { height in
      guard height > 0, abs(topChromeHeight - height) > 0.5 else { return }
      topChromeHeight = height
    }
    .onPreferenceChange(WorkQuestionBottomChromeHeightKey.self) { height in
      guard height > 0, abs(bottomChromeHeight - height) > 0.5 else { return }
      bottomChromeHeight = height
    }
    .onChange(of: freeformFocused) { _, focused in
      onFreeformFocusChange?(focused)
    }
    .task(id: question.id) {
      restoreDrafts()
    }
    .task(id: draftSignature) {
      // Keystroke debounce: each edit cancels the pending sleep and restarts it,
      // so a burst of typing costs one write instead of one per character.
      guard didRestoreDrafts else { return }
      try? await Task.sleep(for: workDraftAutosaveDebounce)
      guard !Task.isCancelled else { return }
      persistDrafts()
    }
    .onDisappear {
      // Navigating away is exactly the case the debounce would miss.
      guard didRestoreDrafts else { return }
      persistDrafts()
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("\(askerLine). \(activeQuestion.question)")
  }

  /// Change fingerprint for the autosave debounce. Hash-based rather than a
  /// concatenated string so a long freeform answer doesn't rebuild a big value
  /// on every keystroke.
  private var draftSignature: Int {
    var hasher = Hasher()
    hasher.combine(question.id)
    hasher.combine(currentPage)
    hasher.combine(singleQuestionFreeformText)
    for key in selections.keys.sorted() {
      hasher.combine(key)
      hasher.combine(selections[key]?.sorted() ?? [])
    }
    for key in freeformByQuestion.keys.sorted() {
      hasher.combine(key)
      hasher.combine(freeformByQuestion[key] ?? "")
    }
    return hasher.finalize()
  }

  @MainActor
  private func restoreDrafts() {
    defer { didRestoreDrafts = true }
    guard let stored = WorkQuestionDraftStore.load(question.id) else { return }
    // Only restore into an untouched card — a card already mid-edit (the same
    // request re-rendering) must win over what's on disk.
    guard selections.isEmpty, freeformByQuestion.isEmpty, singleQuestionFreeformText.isEmpty else { return }
    selections = stored.selections
    freeformByQuestion = stored.freeform
    singleQuestionFreeformText = stored.sharedFreeform
    if stored.page > 0, stored.page < question.questions.count {
      currentPage = stored.page
    }
  }

  /// Questions whose freeform answer is a secret (rendered in a `SecureField`).
  /// Their text is never written to disk — the resolved card already refuses to
  /// echo it back, and UserDefaults is an App Group store shared with the widget
  /// extension, so persisting it would put a credential in plaintext.
  private var secretQuestionIds: Set<String> {
    Set(question.questions.filter(\.isSecret).map(\.questionId))
  }

  private func persistDrafts() {
    let secretIds = secretQuestionIds
    WorkQuestionDraftStore.save(
      WorkQuestionDraftStore.Snapshot(
        // Selections are excluded for a secret question too, not just freeform:
        // when such a question carries options, the chosen option value IS the
        // secret answer, and persisting it would leak exactly what the
        // SecureField exists to protect.
        selections: selections.filter { !secretIds.contains($0.key) },
        freeform: freeformByQuestion.filter { !secretIds.contains($0.key) },
        // The shared freeform belongs to the single-question card's only
        // question, so it inherits that question's secrecy.
        sharedFreeform: question.primary.isSecret ? "" : singleQuestionFreeformText,
        page: currentPage
      ),
      for: question.id
    )
  }

  private func chromeHeightReader<K: PreferenceKey>(_ key: K.Type) -> some View where K.Value == CGFloat {
    GeometryReader { geo in
      Color.clear.preference(key: key, value: geo.size.height)
    }
  }

  /// Pinned above the scroll region. Deliberately minimal — provider verb and
  /// (when paged) the question tabs — so its height stays bounded no matter how
  /// verbose the request is.
  @ViewBuilder
  private var topChrome: some View {
    VStack(alignment: .leading, spacing: 10) {
      providerRow
      if isPaged {
        questionTabStrip
      }
    }
  }

  /// Everything that can be arbitrarily long lives here and scrolls: the
  /// question text itself, the request body, impact/default meta rows, and the
  /// option list. Previously the question text sat in the fixed header, so a
  /// long prompt pushed the footer off-screen even when the options fit.
  @ViewBuilder
  private var scrollableBody: some View {
    VStack(alignment: .leading, spacing: 10) {
      headerRow
      questionPage(activeQuestion)
    }
  }

  /// Pinned below the scroll region so Send/Decline are always reachable.
  @ViewBuilder
  private var bottomChrome: some View {
    VStack(alignment: .leading, spacing: 12) {
      if activeQuestion.allowsFreeform {
        freeformRow(for: activeQuestion)
      }
      footerRow
    }
  }

  /// Allow or Deny and nothing to type: a tap on either answers, so Decline
  /// and Send would only repeat them.
  private var answersByTap: Bool {
    !isPaged && !activeQuestion.multiSelect && !activeQuestion.allowsFreeform && onDismiss == nil
      && activeQuestion.options.contains { $0.value == "deny" }
  }

  /// Provider-identified header: logo + "{Provider} asks" verb. Replaces the
  /// old clock-icon "Input needed · Claude" treatment from the desktop redesign.
  /// Kept out of the scroll region so the card always identifies itself.
  @ViewBuilder
  private var providerRow: some View {
    HStack(spacing: 8) {
      if let scoutAvatar {
        BotAvatarView(look: scoutAvatar.look, size: 24, state: .still)
      } else {
        WorkProviderBareLogo(
          provider: resolvedProvider,
          fallbackSymbol: providerIcon(resolvedProvider ?? ""),
          tint: providerAccent,
          size: 18
        )
      }
      Text(askerLine)
        .font(.caption.weight(.semibold))
        .foregroundStyle(scoutAvatar == nil ? providerAccent : ADEColor.textPrimary)
      Spacer(minLength: 0)
    }
    .accessibilityHidden(true)
  }

  @ViewBuilder
  private var headerRow: some View {
    VStack(alignment: .leading, spacing: 8) {
      // Optional kicker: the question's short `header` shown above the prompt.
      if let header = activeQuestion.header, !header.isEmpty, !(answersByTap && scoutAvatar != nil) {
        Text(header.uppercased())
          .font(.caption2.weight(.bold))
          .tracking(0.6)
          .foregroundStyle(ADEColor.textMuted)
      }

      // The question text, rendered once. The old top-level title that simply
      // echoed the question is gone; only a request-level description that
      // differs from the question text is shown (below).
      Text(activeQuestion.question)
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(ADEColor.textPrimary)
        .frame(maxWidth: .infinity, alignment: .leading)

      if !isPaged, let body = question.body, !body.isEmpty,
         normalizedText(body) != normalizedText(activeQuestion.question),
         normalizedText(body) != normalizedText(question.title ?? "") {
        Text(body)
          .font(.caption)
          .foregroundStyle(ADEColor.textSecondary)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
    }
  }

  private func normalizedText(_ value: String) -> String {
    value
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .lowercased()
  }

  @ViewBuilder
  private func questionPage(_ q: WorkPendingQuestion) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      if let impact = q.impact, !impact.isEmpty, scoutAvatar != nil {
        // Where it runs, quiet, as on the desktop.
        Text(impact)
          .font(.caption)
          .foregroundStyle(ADEColor.textSecondary)
          .frame(maxWidth: .infinity, alignment: .leading)
      } else if let impact = q.impact, !impact.isEmpty {
        WorkStructuredQuestionMetaRow(
          icon: "exclamationmark.triangle",
          label: "Impact",
          value: impact,
          tint: ADEColor.warning
        )
      }

      if let assumption = q.defaultAssumption, !assumption.isEmpty {
        WorkStructuredQuestionMetaRow(
          icon: "wand.and.stars",
          label: "Default",
          value: assumption,
          tint: ADEColor.accent
        )
      }

      if !q.options.isEmpty {
        VStack(alignment: .leading, spacing: 8) {
          ForEach(Array(q.options.enumerated()), id: \.offset) { _, option in
            optionRow(for: option, in: q)
          }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  // Horizontal tab strip replacing the old nested page-view pager: one chip per
  // question (answered chips get a checkmark) plus an answered-count caption.
  @ViewBuilder
  private var questionTabStrip: some View {
    VStack(alignment: .leading, spacing: 6) {
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 6) {
          ForEach(Array(question.questions.enumerated()), id: \.offset) { index, q in
            questionTabChip(index: index, question: q)
          }
        }
        .padding(.horizontal, 1)
      }
      Text("\(answeredCount) of \(question.questions.count) answered")
        .font(.caption2)
        .foregroundStyle(ADEColor.textMuted)
    }
  }

  @ViewBuilder
  private func questionTabChip(index: Int, question q: WorkPendingQuestion) -> some View {
    let isSelected = index == currentPage
    let answered = isQuestionAnswered(q)
    let chipLabel: String = {
      if let header = q.header?.trimmingCharacters(in: .whitespacesAndNewlines), !header.isEmpty {
        return header
      }
      return "Q\(index + 1)"
    }()
    Button {
      withAnimation(.easeInOut(duration: 0.18)) { currentPage = index }
    } label: {
      HStack(spacing: 4) {
        if answered {
          Image(systemName: "checkmark.circle.fill")
            .font(.caption2.weight(.semibold))
            .foregroundStyle(ADEColor.success)
        }
        Text(chipLabel)
          .font(.caption.weight(isSelected ? .semibold : .regular))
          .lineLimit(1)
      }
      .foregroundStyle(isSelected ? ADEColor.textPrimary : ADEColor.textSecondary)
      .padding(.horizontal, 10)
      .padding(.vertical, 6)
      .background(
        isSelected ? providerAccent.opacity(0.16) : ADEColor.surfaceBackground.opacity(0.6),
        in: Capsule(style: .continuous)
      )
      .overlay(
        Capsule(style: .continuous)
          .stroke(isSelected ? providerAccent.opacity(0.5) : ADEColor.border.opacity(0.25), lineWidth: 0.8)
      )
    }
    .buttonStyle(.plain)
    .disabled(busy)
    .accessibilityLabel("Question \(index + 1) of \(question.questions.count)\(answered ? ", answered" : "")")
  }

  private func isQuestionAnswered(_ q: WorkPendingQuestion) -> Bool {
    if !(selections[q.questionId] ?? []).isEmpty { return true }
    let freeform = (freeformByQuestion[q.questionId] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    return !freeform.isEmpty
  }

  private var answeredCount: Int {
    question.questions.filter { isQuestionAnswered($0) }.count
  }

  @ViewBuilder
  private func freeformRow(for q: WorkPendingQuestion) -> some View {
    let binding = freeformBinding(for: q)
    Group {
      if q.isSecret {
        SecureField(q.options.isEmpty ? "Response" : "Optional response", text: binding)
          .focused($freeformFocused)
          .adeInsetField(cornerRadius: 14, padding: 12)
          .disabled(busy)
      } else {
        TextField(q.options.isEmpty ? "Response" : "Optional response", text: binding, axis: .vertical)
          .focused($freeformFocused)
          .lineLimit(1...4)
          .adePromptInputTraits()
          .adeInsetField(cornerRadius: 14, padding: 12)
          .disabled(busy)
      }
    }
    // Standard iOS escape hatch from a multi-line field: the vertical-axis
    // TextField swallows Return as a newline, so without an explicit Done there
    // is no way to lower the keyboard.
    //
    // Gated on `freeformFocused` rather than declared unconditionally: keyboard
    // toolbars are scoped to the enclosing view, and this card is mounted a few
    // points above the main chat composer — a UITextView this Done button cannot
    // dismiss. If the toolbar ever surfaced over that keyboard, the button would
    // silently do nothing, which is worse than having no button at all.
    .toolbar {
      if freeformFocused {
        ToolbarItemGroup(placement: .keyboard) {
          Spacer()
          Button("Done") { freeformFocused = false }
            .accessibilityLabel("Dismiss keyboard")
        }
      }
    }
  }

  @ViewBuilder
  private var footerRow: some View {
    HStack(spacing: 10) {
      // Second, always-visible way down from the keyboard — the footer is now
      // pinned, so this stays reachable even with a long answer typed.
      if freeformFocused {
        Button {
          freeformFocused = false
        } label: {
          Image(systemName: "keyboard.chevron.compact.down")
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(ADEColor.textSecondary)
            .frame(width: 32, height: 32)
            .background(ADEColor.surfaceBackground.opacity(0.6), in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Dismiss keyboard")
        .transition(.opacity)
      }

      Button("Decline") {
        Task { await declineQuestion() }
      }
      .buttonStyle(.glass)
      .tint(ADEColor.danger)
      .disabled(busy)

      if onDismiss != nil {
        Button("Dismiss") {
          Task { await dismissQuestion() }
        }
        .buttonStyle(.glass)
        .tint(ADEColor.textSecondary)
        .disabled(busy)
        .accessibilityHint("Closes the question without answering it.")
      }

      Spacer(minLength: 8)

      Button(submitLabel) {
        Task { await submitAll() }
      }
      .buttonStyle(.glassProminent)
      .tint(providerAccent)
      .disabled(busy || !canSubmit)
    }
    .animation(.smooth(duration: 0.18), value: freeformFocused)
  }

  private var submitLabel: String {
    if isPaged { return "Send answers" }
    if activeQuestion.options.isEmpty { return "Send answer" }
    return "Send"
  }

  private var canSubmit: Bool {
    if !isPaged {
      let selected = selections[activeQuestion.questionId] ?? []
      let freeform = singleQuestionFreeformText.trimmingCharacters(in: .whitespacesAndNewlines)
      if activeQuestion.options.isEmpty {
        return !freeform.isEmpty
      }
      return !selected.isEmpty || (activeQuestion.allowsFreeform && !freeform.isEmpty)
    }

    // Multi-question card: require at least one answer (selection OR freeform)
    // per question that has options. Questions that are freeform-only need
    // non-empty text before Send unlocks.
    for q in question.questions {
      let selected = selections[q.questionId] ?? []
      let freeform = (freeformByQuestion[q.questionId] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      if q.options.isEmpty {
        if freeform.isEmpty { return false }
      } else if q.multiSelect {
        if selected.isEmpty && (!q.allowsFreeform || freeform.isEmpty) { return false }
      } else {
        if selected.isEmpty && (!q.allowsFreeform || freeform.isEmpty) { return false }
      }
    }
    return true
  }

  @MainActor
  private func submitAll() async {
    let payload = WorkQuestionAnswerBuilder.build(
      questions: question.questions,
      selections: selections,
      freeformByQuestion: freeformByQuestion,
      sharedFreeform: singleQuestionFreeformText,
      isPaged: isPaged
    )
    // Only discard the answers once the host has accepted them. A failed send
    // restores the card; it must come back with the user's work intact.
    if await onSubmitAll(payload.answers, payload.sharedFreeform) {
      clearQuestionDrafts()
    }
  }

  @MainActor
  private func declineQuestion() async {
    if await onDecline() {
      clearQuestionDrafts()
    }
  }

  @MainActor
  private func dismissQuestion() async {
    guard let onDismiss else { return }
    if await onDismiss() {
      clearQuestionDrafts()
    }
  }

  @MainActor
  private func clearQuestionDrafts() {
    // Drop the persisted copy first: the request is answered, so a later
    // debounce tick must not be able to write it back.
    WorkQuestionDraftStore.clear(question.id)
    if !singleQuestionFreeformText.isEmpty {
      singleQuestionFreeformText = ""
    }
    if !selections.isEmpty {
      selections.removeAll()
    }
    if !freeformByQuestion.isEmpty {
      freeformByQuestion.removeAll()
    }
    if !expandedPreviews.isEmpty {
      expandedPreviews.removeAll()
    }
    if currentPage != 0 {
      currentPage = 0
    }
  }

  private func freeformBinding(for q: WorkPendingQuestion) -> Binding<String> {
    if !isPaged {
      return $singleQuestionFreeformText
    }
    return Binding(
      get: { freeformByQuestion[q.questionId] ?? "" },
      set: { newValue in
        guard freeformByQuestion[q.questionId] != newValue else { return }
        freeformByQuestion[q.questionId] = newValue
      }
    )
  }

  @ViewBuilder
  private func optionRow(for option: WorkPendingQuestionOption, in q: WorkPendingQuestion) -> some View {
    let selectedSet = selections[q.questionId] ?? []
    let selected = selectedSet.contains(option.value)
    let expanded = expandedPreviews.contains(previewKey(for: q, option: option))
    let showsCheckbox = q.multiSelect
    let accent = providerAccent
    VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .top, spacing: 10) {
        Button {
          tapOption(option, in: q)
        } label: {
          VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
              if showsCheckbox {
                Image(systemName: selected ? "checkmark.square.fill" : "square")
                  .foregroundStyle(selected ? accent : ADEColor.textSecondary)
              } else if selected {
                Image(systemName: "largecircle.fill.circle")
                  .foregroundStyle(accent)
              }
              Text(option.label)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(ADEColor.textPrimary)
              if option.recommended {
                Text("★ Recommended")
                  .font(.caption2.weight(.bold))
                  .foregroundStyle(ADEColor.success)
                  .padding(.horizontal, 6)
                  .padding(.vertical, 2)
                  .background(ADEColor.success.opacity(0.14), in: Capsule())
              }
              Spacer(minLength: 0)
            }
            if let description = option.description, !description.isEmpty {
              Text(description)
                .font(.caption)
                .foregroundStyle(ADEColor.textSecondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(10)
          .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
              .fill(selected ? accent.opacity(0.18) : ADEColor.surfaceBackground.opacity(0.6))
          )
          .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
              .stroke(selected ? accent.opacity(0.6) : ADEColor.border.opacity(0.25), lineWidth: 0.8)
          )
        }
        .buttonStyle(.plain)
        .disabled(busy)
        // Expose options as radio buttons (single-select) or checkboxes
        // (multi-select) so VoiceOver announces selection state like a form.
        // The Button already carries `.isButton`; add `.isSelected` so the
        // current choice is read as selected, and describe the control kind.
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityValue(showsCheckbox
          ? "Checkbox, \(selected ? "checked" : "unchecked")"
          : (selected ? "Selected" : "Not selected"))
        .accessibilityLabel(option.recommended ? "\(option.label), recommended" : option.label)

        if let preview = option.preview, !preview.isEmpty {
          Button {
            let key = previewKey(for: q, option: option)
            if expandedPreviews.contains(key) {
              expandedPreviews.remove(key)
            } else {
              expandedPreviews.insert(key)
            }
          } label: {
            Image(systemName: expanded ? "chevron.up" : "chevron.down")
              .font(.caption.weight(.semibold))
              .foregroundStyle(ADEColor.textSecondary)
              .padding(8)
              .background(ADEColor.surfaceBackground.opacity(0.5), in: Circle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel(expanded ? "Hide preview" : "Show preview")
          .disabled(busy)
        }
      }

      if expanded, let preview = option.preview, !preview.isEmpty {
        previewPanel(text: preview, format: option.previewFormat)
      }
    }
  }

  @ViewBuilder
  private func previewPanel(text: String, format: String?) -> some View {
    let isMarkdownFormat = (format?.lowercased() ?? "markdown") == "markdown"
    Group {
      // Wireframes (ASCII box-drawing / bullet glyphs) must keep their column
      // alignment, so they render in a true monospace block with whitespace and
      // newlines preserved and horizontal scrolling allowed — collapsing them
      // through the markdown renderer destroyed the alignment. Plain markdown
      // previews without box-drawing chars still go through the markdown path.
      if workPreviewIsWireframe(text) || !isMarkdownFormat {
        // Horizontal ScrollView + intrinsic-width monospace Text: columns stay
        // aligned and wide wireframes scroll sideways instead of wrapping.
        ScrollView(.horizontal, showsIndicators: false) {
          Text(text)
            .font(.system(.caption, design: .monospaced))
            .foregroundStyle(ADEColor.textPrimary)
            .fixedSize(horizontal: true, vertical: true)
            .textSelection(.enabled)
            .multilineTextAlignment(.leading)
        }
      } else {
        WorkMarkdownRenderer(markdown: text)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
    }
    .padding(10)
    .background(ADEColor.surfaceBackground.opacity(0.4), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
  }

  private func previewKey(for q: WorkPendingQuestion, option: WorkPendingQuestionOption) -> String {
    "\(q.questionId)::\(option.value)"
  }

  private func tapOption(_ option: WorkPendingQuestionOption, in q: WorkPendingQuestion) {
    // Tap-to-submit is intentional ONLY for single-question, single-select
    // cards with concrete options. Multi-question cards collect selections
    // and require an explicit Send so users can answer every page first.
    let singleQuestionSingleSelect = !isPaged && !q.multiSelect && !q.options.isEmpty
    var current = selections[q.questionId] ?? []
    if q.multiSelect {
      if current.contains(option.value) {
        current.remove(option.value)
      } else {
        current.insert(option.value)
      }
      selections[q.questionId] = current
    } else {
      selections[q.questionId] = [option.value]
    }
    if singleQuestionSingleSelect {
      let freeform = singleQuestionFreeformText.trimmingCharacters(in: .whitespacesAndNewlines)
      Task { @MainActor in
        if await onSelectOption(option, freeform.isEmpty ? nil : freeform) {
          clearQuestionDrafts()
        }
      }
    }
  }
}

private struct WorkStructuredQuestionMetaRow: View {
  let icon: String
  let label: String
  let value: String
  let tint: Color

  var body: some View {
    HStack(alignment: .top, spacing: 8) {
      Image(systemName: icon)
        .font(.caption2.weight(.semibold))
        .foregroundStyle(tint)
        .frame(width: 18, height: 18)
      VStack(alignment: .leading, spacing: 2) {
        Text(label.uppercased())
          .font(.caption2.weight(.bold))
          .tracking(0.6)
          .foregroundStyle(ADEColor.textMuted)
        Text(value)
          .font(.caption)
          .foregroundStyle(ADEColor.textSecondary)
      }
      Spacer(minLength: 0)
    }
  }
}

struct WorkModelSelectionPendingCard: View {
  /// Not `@EnvironmentObject`: renders inside a transcript cell (see
  /// `WorkSyncServiceReference`); only the picker sheet needs the object.
  @Environment(\.workSyncService) private var syncReference

  let request: WorkPendingModelSelectionModel
  let busy: Bool
  let onConfirm: @MainActor (String) async -> Void
  let onCancel: @MainActor () async -> Void

  @State private var selectedModelId: String
  @State private var selectedProvider: String
  @State private var selectedReasoningEffort: String
  @State private var selectedCodexFastMode: Bool
  @State private var selectedModel: WorkModelOption?
  @State private var pickerPresented = false

  init(
    request: WorkPendingModelSelectionModel,
    busy: Bool,
    onConfirm: @escaping @MainActor (String) async -> Void,
    onCancel: @escaping @MainActor () async -> Void
  ) {
    self.request = request
    self.busy = busy
    self.onConfirm = onConfirm
    self.onCancel = onCancel
    _selectedModelId = State(initialValue: "")
    _selectedProvider = State(initialValue: "claude")
    _selectedReasoningEffort = State(initialValue: "")
    _selectedCodexFastMode = State(initialValue: false)
    _selectedModel = State(initialValue: nil)
  }

  private var requestResetKey: String {
    [
      request.id,
      request.role,
      request.tag,
      request.workDescription ?? "",
      request.filesHint.joined(separator: "\u{1F}"),
      request.dependsOn.joined(separator: "\u{1F}"),
      request.availableModelIds?.joined(separator: "\u{1F}") ?? ""
    ].joined(separator: "\u{1E}")
  }

  private func resetSelectionState() {
    selectedModelId = ""
    selectedProvider = "claude"
    selectedReasoningEffort = ""
    selectedCodexFastMode = false
    selectedModel = nil
    pickerPresented = false
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      header
      selectedModelSummary
      footer
    }
    .adeGlassCard(cornerRadius: 18, padding: 14)
    .sheet(isPresented: $pickerPresented) {
      if let syncService = syncReference.service {
        WorkModelPickerSheet(
          currentModelId: selectedModelId,
          currentProvider: selectedProvider,
          currentReasoningEffort: selectedReasoningEffort,
          currentCodexFastMode: selectedCodexFastMode,
          availableModelIds: request.availableModelIds,
          isBusy: busy,
          onSelect: { option, pickedReasoning, provider, pickedFastMode in
            selectedModel = option
            selectedModelId = option.id
            selectedProvider = provider
            let nextReasoning = pickedReasoning ?? ""
            if nextReasoning != selectedReasoningEffort {
              selectedReasoningEffort = nextReasoning
            }
            if pickedFastMode != selectedCodexFastMode {
              selectedCodexFastMode = pickedFastMode
            }
          }
        )
        .environmentObject(syncService)
      }
    }
    .onChange(of: requestResetKey) { _, _ in
      resetSelectionState()
    }
  }

  @ViewBuilder
  private var header: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(spacing: 8) {
        Image(systemName: "cpu")
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(ADEColor.accent)
        Text(request.title)
          .font(.headline)
          .foregroundStyle(ADEColor.textPrimary)
      }
      if let workDescription = request.workDescription, !workDescription.isEmpty {
        Text(workDescription)
          .font(.subheadline)
          .foregroundStyle(ADEColor.textSecondary)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
      briefingList(label: "Files it touches", values: request.filesHint)
      briefingList(label: "Runs after", values: request.dependsOn)
    }
  }

  @ViewBuilder
  private func briefingList(label: String, values: [String]) -> some View {
    if !values.isEmpty {
      VStack(alignment: .leading, spacing: 3) {
        Text(label.uppercased())
          .font(.caption2.weight(.bold))
          .foregroundStyle(ADEColor.textMuted)
        ForEach(Array(values.prefix(4).enumerated()), id: \.offset) { _, value in
          Text(value)
            .font(.caption.monospaced())
            .foregroundStyle(ADEColor.textSecondary)
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        if values.count > 4 {
          Text("+\(values.count - 4) more")
            .font(.caption2.weight(.semibold))
            .foregroundStyle(ADEColor.textMuted)
        }
      }
      .padding(.top, 2)
    }
  }

  @ViewBuilder
  private var selectedModelSummary: some View {
    HStack(alignment: .center, spacing: 10) {
      WorkProviderLogo(provider: selectedProvider, size: 30)
      VStack(alignment: .leading, spacing: 4) {
        Text(selectedModelDisplayName)
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(selectedModelId.isEmpty ? ADEColor.textMuted : ADEColor.textPrimary)
          .lineLimit(1)
        HStack(spacing: 6) {
          Text(selectedProvider.isEmpty ? "provider" : selectedProvider)
          if !selectedModelId.isEmpty {
            Text("·")
            Text(selectedModelId)
          }
          if !selectedReasoningEffort.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            Text("·")
            Text(selectedReasoningEffort.capitalized)
          }
          if selectedCodexFastMode {
            Text("·")
            Image(systemName: "bolt.fill")
              .font(.caption2.weight(.bold))
              .foregroundStyle(ADEColor.warning)
              .accessibilityLabel("Fast mode on")
            Text("Fast")
          }
        }
        .font(.caption.monospaced())
        .foregroundStyle(ADEColor.textSecondary)
        .lineLimit(1)
      }
      Spacer(minLength: 8)
      Button {
        pickerPresented = true
      } label: {
        Image(systemName: selectedModelId.isEmpty ? "plus.circle" : "arrow.triangle.2.circlepath")
          .font(.subheadline.weight(.semibold))
      }
      .buttonStyle(.glass)
      .tint(ADEColor.accent)
      .disabled(busy)
      .accessibilityLabel(selectedModelId.isEmpty ? "Choose model" : "Change model")
    }
    .padding(12)
    .background(ADEColor.surfaceBackground.opacity(0.55), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 14, style: .continuous)
        .stroke(ADEColor.glassBorder, lineWidth: 0.5)
    )
  }

  @ViewBuilder
  private var footer: some View {
    HStack(spacing: 10) {
      Button("Cancel") {
        Task { await onCancel() }
      }
      .buttonStyle(.glass)
      .tint(ADEColor.danger)
      .disabled(busy)

      Spacer(minLength: 8)

      Button(selectedModelId.isEmpty ? "Choose model" : "Confirm") {
        if selectedModelId.isEmpty {
          pickerPresented = true
        } else {
          Task { await confirmSelection() }
        }
      }
      .buttonStyle(.glassProminent)
      .tint(ADEColor.accent)
      .disabled(busy)
    }
  }

  private var selectedModelDisplayName: String {
    if let selectedModel {
      return selectedModel.displayName
    }
    if let known = workKnownModelDisplayName(selectedModelId) {
      return known
    }
    return selectedModelId.isEmpty ? "No model selected" : selectedModelId
  }

  @MainActor
  private func confirmSelection() async {
    let trimmedModelId = selectedModelId.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedModelId.isEmpty else {
      pickerPresented = true
      return
    }
    let trimmedProvider = selectedProvider.trimmingCharacters(in: .whitespacesAndNewlines)
    let trimmedEffort = selectedReasoningEffort.trimmingCharacters(in: .whitespacesAndNewlines)
    let answer = WorkModelSelectionChoice(
      provider: trimmedProvider.isEmpty ? "claude" : trimmedProvider,
      modelId: trimmedModelId,
      reasoningEffort: trimmedEffort.isEmpty ? nil : trimmedEffort,
      fastMode: selectedCodexFastMode ? true : nil
    )
    guard let json = workModelSelectionJSONString(answer) else { return }
    await onConfirm(json)
  }

  private func workModelSelectionJSONString(_ answer: WorkModelSelectionChoice) -> String? {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    guard let data = try? encoder.encode(answer) else { return nil }
    return String(data: data, encoding: .utf8)
  }
}

struct WorkPermissionCard: View {
  let permission: WorkPendingPermissionModel
  let busy: Bool
  let onDecision: @MainActor (AgentChatApprovalDecision) async -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 8) {
        Image(systemName: "lock.shield")
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(ADEColor.warning)
        Text("Permission requested")
          .font(.headline)
          .foregroundStyle(ADEColor.textPrimary)
      }

      Text(permission.description)
        .font(.subheadline)
        .foregroundStyle(ADEColor.textSecondary)
        .frame(maxWidth: .infinity, alignment: .leading)

      if !permission.tool.isEmpty && permission.tool != "tool" {
        HStack(spacing: 6) {
          Text("Tool")
            .font(.caption2.weight(.bold))
            .tracking(0.6)
            .foregroundStyle(ADEColor.textMuted)
          Text(permission.tool)
            .font(.caption.monospaced())
            .foregroundStyle(ADEColor.textPrimary)
        }
      }

      if let detail = permission.detail, !detail.isEmpty {
        WorkStructuredOutputBlock(title: "Details", text: detail)
      }

      HStack(spacing: 10) {
        Button("Allow") {
          Task { await onDecision(.accept) }
        }
        .buttonStyle(.glassProminent)
        .tint(ADEColor.success)
        .disabled(busy)

        Button("Allow for session") {
          Task { await onDecision(.acceptForSession) }
        }
        .buttonStyle(.glass)
        .tint(ADEColor.accent)
        .disabled(busy)

        Button("Decline") {
          Task { await onDecision(.decline) }
        }
        .buttonStyle(.glass)
        .tint(ADEColor.danger)
        .disabled(busy)
      }
    }
    .adeGlassCard(cornerRadius: 18, padding: 14)
  }
}

/// Calm two-tier approval card for starting a DAEX Cloud lane computer (Linux or Mac).
/// One-time start is primary; always-allow options sit quietly beneath a divider,
/// with a plain note explaining what is covered and pointing to Settings › DAEX Cloud.
/// Compact, iPhone Duo–adaptive approval card for starting a DAEX Cloud lane
/// computer (Linux or Mac) or the DAEX Cloud iPhone.
///
/// Primary one-time start + "Not now" stay front and center. The three
/// always-allow choices sit inside a native SwiftUI `Menu` (which automatically
/// repositions around iPhone Duo's fold and reserved regions), beside a direct
/// link that opens `CloudLimitsScreen` ("What agents may do").
struct WorkCloudLaneApprovalCard: View {
  let card: WorkCloudLaneApprovalCardModel
  let askerLine: String
  let resolvedProvider: String?
  let providerAccent: Color
  let busy: Bool
  let onPick: @MainActor (String) async -> Void
  let onDecline: @MainActor () async -> Void
  let onOpenLimits: () -> Void

  @Environment(\.ctoBotAvatar) private var scoutAvatar

  private var cardTint: Color {
    if card.isMac { return ADEColor.warning }
    if card.isIphone { return Color.indigo }
    return ADEColor.accent
  }

  private var osSymbol: String {
    if card.isMac { return "desktopcomputer" }
    if card.isIphone { return "iphone" }
    return "cloud.fill"
  }

  private var alwaysMenuHeading: String {
    if card.isMac { return "Always allow \(Brand.cloudName) Macs" }
    if card.isIphone { return "Always allow \(Brand.cloudName) iPhone" }
    return "Always allow Linux lanes"
  }

  private func optionSymbol(for value: String) -> String {
    switch value {
    case "always_agent": return scoutAvatar != nil ? "cpu" : "bubble.left"
    case "always_project": return "point.3.connected.trianglepath.dotted"
    default: return "globe"
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 7) {
        if let scoutAvatar {
          BotAvatarView(look: scoutAvatar.look, size: 20, state: .still)
        } else {
          WorkProviderBareLogo(
            provider: resolvedProvider,
            fallbackSymbol: providerIcon(resolvedProvider ?? ""),
            tint: providerAccent,
            size: 15
          )
        }
        Text(askerLine)
          .font(.caption.weight(.medium))
          .foregroundStyle(ADEColor.textSecondary)
        Spacer(minLength: 0)
        Button {
          ADEHaptics.light()
          onOpenLimits()
        } label: {
          Image(systemName: "gearshape")
            .font(.caption.weight(.medium))
            .foregroundStyle(ADEColor.textMuted)
            .frame(width: 28, height: 28)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Open What agents may do in Settings")
      }

      HStack(alignment: .top, spacing: 10) {
        Image(systemName: osSymbol)
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(cardTint)
          .frame(width: 28, height: 28)
          .background(cardTint.opacity(0.15), in: RoundedRectangle(cornerRadius: 8, style: .continuous))

        VStack(alignment: .leading, spacing: 3) {
          Text(card.question)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(ADEColor.textPrimary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)

          if !card.specsLine.isEmpty {
            Text(card.specsLine)
              .font(.caption)
              .foregroundStyle(ADEColor.textSecondary)
              .frame(maxWidth: .infinity, alignment: .leading)
              .fixedSize(horizontal: false, vertical: true)
          }

          if let detailLine = card.detailLine, !detailLine.isEmpty {
            Text(detailLine)
              .font(.caption2)
              .foregroundStyle(ADEColor.textMuted)
              .frame(maxWidth: .infinity, alignment: .leading)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
      }

      if let notice = card.limitNotice, !notice.isEmpty {
        HStack(alignment: .top, spacing: 7) {
          Image(systemName: "exclamationmark.circle.fill")
            .font(.caption)
            .foregroundStyle(ADEColor.warning)
            .padding(.top, 1)
          Text(notice)
            .font(.caption)
            .foregroundStyle(ADEColor.textPrimary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(8)
        .background(ADEColor.warning.opacity(0.12), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
      }

      HStack(spacing: 8) {
        Button {
          ADEHaptics.light()
          Task { await onPick("yes") }
        } label: {
          Text(card.confirmLabel)
            .font(.subheadline.weight(.semibold))
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.glassProminent)
        .tint(cardTint)
        .disabled(busy)

        Button("Not now") {
          ADEHaptics.light()
          Task { await onDecline() }
        }
        .buttonStyle(.glass)
        .tint(ADEColor.textSecondary)
        .disabled(busy)
      }

      HStack(spacing: 10) {
        if !card.alwaysAllowOptions.isEmpty {
          ADEMenu {
            Section(alwaysMenuHeading) {
              ForEach(card.alwaysAllowOptions) { option in
                Button {
                  ADEHaptics.light()
                  Task { await onPick(option.value) }
                } label: {
                  Label(option.label, systemImage: optionSymbol(for: option.value))
                }
              }
            }
            if !card.alwaysAllowNote.isEmpty {
              Section {
                Text(card.alwaysAllowNote)
              }
            }
            Section {
              Button {
                ADEHaptics.light()
                onOpenLimits()
              } label: {
                Label("What agents may do", systemImage: "gearshape")
              }
            }
          } label: {
            HStack(spacing: 4) {
              Text("Always allow")
                .font(.caption.weight(.medium))
              Image(systemName: "chevron.down")
                .font(.caption2.weight(.semibold))
            }
            .foregroundStyle(cardTint)
            .padding(.vertical, 4)
            .contentShape(Rectangle())
          }
          .disabled(busy)
          .accessibilityLabel("Always allow options")
        }

        Spacer(minLength: 4)

        Button {
          ADEHaptics.light()
          onOpenLimits()
        } label: {
          HStack(spacing: 3) {
            Text("What agents may do")
              .font(.caption)
            Image(systemName: "chevron.right")
              .font(.caption2.weight(.semibold))
          }
          .foregroundStyle(ADEColor.textMuted)
          .padding(.vertical, 4)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      }
    }
    .adeGlassCard(cornerRadius: 16, padding: 13)
    .overlay(
      RoundedRectangle(cornerRadius: 16, style: .continuous)
        .stroke(cardTint.opacity(0.30), lineWidth: 1)
    )
    .accessibilityElement(children: .contain)
    .accessibilityLabel("\(askerLine). \(card.question)")
  }
}
