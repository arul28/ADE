import {
  describeFallbackChain,
  type AgentChatFallbackChain,
  type AgentChatFallbackChainState,
} from "../../../../shared/chatFallbackChain";
import { isProviderInstanceProvider } from "../../../../shared/types/providerInstances";

/** "3:40 PM". */
export function fallbackShortTime(iso: string): string | null {
  const at = new Date(iso);
  return Number.isFinite(at.getTime()) ? at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : null;
}

/** "at 3:40 PM", or "on Dec 2 at 9:00 AM" when the time is not today. */
export function fallbackReturnTimeLabel(iso: string, nowMs: number = Date.now()): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return "when it resets";
  const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const sameDay = new Date(nowMs).toDateString() === at.toDateString();
  return sameDay ? `at ${time}` : `on ${at.toLocaleDateString([], { month: "short", day: "numeric" })} at ${time}`;
}

/**
 * When a provider account this chat left at a limit counts as limited until,
 * from `fallbackChainState.limited`. Null when it is not limited now.
 * `instanceId` null matches any account of that provider.
 */
export function fallbackLimitedUntil(
  state: AgentChatFallbackChainState | null | undefined,
  provider: string | null | undefined,
  instanceId: string | null | undefined,
  nowMs: number = Date.now(),
): { until: string; resetKnown: boolean } | null {
  if (!state || !provider) return null;
  const hasAccounts = isProviderInstanceProvider(provider);
  const run = state.limited.find((entry) => entry.provider === provider
    && (!hasAccounts || !instanceId || (entry.instanceId ?? null) === instanceId));
  if (!run) return null;
  const untilMs = Date.parse(run.until);
  if (!Number.isFinite(untilMs) || untilMs <= nowMs) return null;
  return { until: run.until, resetKnown: run.resetKnown };
}

/**
 * What the chain mark beside the model says and shows on hover. A named
 * account reads as the name the host put on its step (`accountLabel`).
 */
export function fallbackChainMarkModel(
  chain: AgentChatFallbackChain,
  state: AgentChatFallbackChainState | null | undefined,
): { label: string | null; tooltip: string; onBackup: boolean; stepIndex: number | null } {
  const stepIndex = state?.stepIndex;
  const onBackup = stepIndex != null && stepIndex >= 0 && stepIndex < chain.steps.length;
  const lines = describeFallbackChain(chain, state)
    // Its "Moved from" line carries a raw ISO time; said again below in local time.
    .filter((line) => !line.startsWith("Moved from "));
  if (state?.origin) {
    lines.push(state.returnAt && chain.returnWhenReset
      ? `Moved from ${state.origin.label}; goes back ${fallbackReturnTimeLabel(state.returnAt)}.`
      : `Moved from ${state.origin.label}.`);
  }
  const back = onBackup && state?.returnAt && chain.returnWhenReset ? fallbackShortTime(state.returnAt) : null;
  const label = onBackup ? `${stepIndex + 1} of ${chain.steps.length}${back ? ` · back ${back}` : ""}` : null;
  return { label, tooltip: lines.join("\n"), onBackup, stepIndex: onBackup ? stepIndex : null };
}
