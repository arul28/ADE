/**
 * Copilot's Auto profiles, as DAEX stores and shows them.
 *
 * Runtime 1.0.117 (SDK 2.0.4) calls Auto with quality tiers "Copilot Fusion":
 * `standard`, `high` and `max` (`github.capi.fusionTier`, `setFusionTier`).
 * `intelligence` is a separate Auto preference, not a Fusion tier. The runtime
 * reports the routing preference behind a tier (`balance`, `hydrafusion`,
 * `hydrafusion-max`) in `session.model_change` and `getCurrent`, and older
 * chats saved `balance` or the retired `efficiency`; all of them map here.
 */
import type { AgentChatCopilotAutoTier, AgentChatCopilotAutoTierOption, AgentChatCopilotFusionTier } from "./types/chat";

/** Picker order. */
export const COPILOT_AUTO_TIERS = ["standard", "high", "max", "intelligence"] as const satisfies readonly AgentChatCopilotAutoTier[];
/** What a CLI flag, a phone or an older client may send; every one normalizes. */
export const COPILOT_AUTO_TIER_INPUT_VALUES = [
  ...COPILOT_AUTO_TIERS,
  "balance", "efficiency", "hydrafusion", "hydrafusion-max",
] as const;

const COPILOT_AUTO_TIER_LABELS: Record<AgentChatCopilotAutoTier, string> = {
  standard: "Standard",
  high: "High",
  max: "Max",
  intelligence: "Intelligence",
};

/**
 * A saved, sent or reported tier as one of DAEX's, or null for "Copilot's
 * default". `balance` (and the retired `efficiency`, which runtime 1.0.112
 * moves to Standard) is Fusion Standard; `hydrafusion` is High and
 * `hydrafusion-max` is Max.
 */
export function normalizeCopilotAutoTier(value: unknown): AgentChatCopilotAutoTier | null {
  if (typeof value !== "string") return null;
  const tier = value.trim().toLowerCase();
  if (tier === "standard" || tier === "balance" || tier === "efficiency") return "standard";
  if (tier === "high" || tier === "hydrafusion") return "high";
  if (tier === "max" || tier === "hydrafusion-max") return "max";
  if (tier === "intelligence") return "intelligence";
  return null;
}

/** The Fusion tier a DAEX tier is, or null for Intelligence. */
export function copilotFusionTierOf(tier: AgentChatCopilotAutoTier | null | undefined): AgentChatCopilotFusionTier | null {
  return tier === "standard" || tier === "high" || tier === "max" ? tier : null;
}

/** High and Max run several passes (a solver, then review and repair), and every pass is a billed model request. */
export function copilotAutoTierIsMultiPass(tier: AgentChatCopilotAutoTier | null | undefined): boolean {
  return tier === "high" || tier === "max";
}

export function copilotAutoTierLabel(tier: AgentChatCopilotAutoTier): string {
  return COPILOT_AUTO_TIER_LABELS[tier];
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * The tiers this account may pick, from the runtime's Auto metadata
 * (`models.list` / `session.model.list` `auto.tiers[]`, `AutoTierDescriptor`).
 * A tier the provider hides from pickers (`pickerVisible: false`) is left out;
 * one it lists but refuses (`enabled: false`, e.g. "This tier is not available
 * for the user's Copilot plan") stays, disabled, with that reason. Unknown
 * preferences (`efficiency`, `fast`, a new provider value) are left out.
 * Returns null when the runtime sent no metadata, so callers keep their default.
 */
export function copilotAutoTierOptionsFromMetadata(auto: unknown): AgentChatCopilotAutoTierOption[] | null {
  if (!auto || typeof auto !== "object") return null;
  const tiers = (auto as { tiers?: unknown }).tiers;
  if (!Array.isArray(tiers)) return null;
  const byTier = new Map<AgentChatCopilotAutoTier, AgentChatCopilotAutoTierOption>();
  for (const raw of tiers) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as { id?: unknown; fusionTier?: unknown; displayName?: unknown; description?: unknown; status?: unknown };
    const tier = normalizeCopilotAutoTier(text(row.fusionTier) ?? row.id);
    // `efficiency` is retired: its row would read as a second Standard.
    if (!tier || byTier.has(tier) || text(row.id) === "efficiency") continue;
    const status = row.status && typeof row.status === "object" ? row.status as { enabled?: unknown; pickerVisible?: unknown; message?: unknown; reason?: unknown } : {};
    if (status.pickerVisible === false) continue;
    const enabled = status.enabled !== false;
    const description = text(row.description);
    const reason = enabled ? undefined : text(status.message) ?? text(status.reason) ?? "Not available on this Copilot plan.";
    byTier.set(tier, {
      tier,
      label: text(row.displayName) ?? copilotAutoTierLabel(tier),
      enabled,
      multiPass: copilotAutoTierIsMultiPass(tier),
      ...(description ? { description } : {}),
      ...(reason ? { reason } : {}),
    });
  }
  return COPILOT_AUTO_TIERS.flatMap((tier) => byTier.get(tier) ?? []);
}

/**
 * What the picker offers: the account's tiers when its machine reported them,
 * else Standard alone. High, Max and Intelligence are never offered blind:
 * Copilot offers each only to some accounts ("Optimize for" tiers appear only
 * when available, and Fusion High and Max need a plan and their models).
 */
export function copilotAutoTierPickerOptions(options: readonly AgentChatCopilotAutoTierOption[] | null | undefined): AgentChatCopilotAutoTierOption[] {
  if (options?.length) return [...options];
  return [{ tier: "standard", label: copilotAutoTierLabel("standard"), enabled: true, multiPass: false }];
}

/**
 * A refusal Copilot gave for a tier this account cannot use, in DAEX's
 * words; null for any other error. The reason is Copilot's own: the plan
 * (`This tier is not available for the user's Copilot plan.`) or a model the
 * tier needs that the account lacks (`Copilot Fusion Max is unavailable
 * because you do not have access to the following required models: GPT-6
 * Astra. …`, runtime 1.0.117), so it is shown as given, never as "the plan".
 */
export function copilotAutoTierRefusalMessage(error: unknown, tier: AgentChatCopilotAutoTier): string | null {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (!/Auto preference "[^"]+" is (?:disabled|unavailable)/i.test(message)) return null;
  const reason = message.match(/is (?:disabled|unavailable): (.+?)(?:; choose an enabled Auto preference.*)?$/i)?.[1]?.trim();
  const name = `Copilot ${copilotFusionTierOf(tier) ? "Fusion " : "Auto "}${copilotAutoTierLabel(tier)}`;
  if (!reason) return `${name} isn't available on this Copilot account.`;
  const said = reason.replace(/the user's/gi, "your").replace(/\.?$/, ".");
  return said.toLowerCase().startsWith(name.toLowerCase()) ? said : `${name} isn't available: ${said}`;
}
