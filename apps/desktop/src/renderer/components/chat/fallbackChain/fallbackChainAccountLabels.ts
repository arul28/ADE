import type { AgentChatFallbackChain } from "../../../../shared/chatFallbackChain";
import { isWebClientMode } from "../../../lib/webClientMode";
import { isReadStillOwned, registerAccountOwnedCache } from "../../../state/accountOwnedCaches";
import type { AccountReadStamp } from "../../../state/accountScopedStorage";

/**
 * Account names (email or label) per machine copy, as the fallback chain
 * editor last read them there. The chain mark's tooltip reads them so a named
 * account never shows as its raw id. It is another machine's data, so it
 * belongs to the account and drops on sign-out or an account change.
 */
const labelsByPin = new Map<string, Map<string, string>>();
registerAccountOwnedCache("fallbackChainAccountLabels", () => labelsByPin.clear());

/** What a named account is called when no name for it is known here. */
export const UNKNOWN_FALLBACK_ACCOUNT = "a named account";

/**
 * Keep names read on `pinKey`, unless the account changed after the read
 * started (`stamp` from `accountReadStamp()` at its start). The hosted web
 * client keeps none.
 */
export function rememberFallbackAccountLabels(
  pinKey: string,
  labels: ReadonlyMap<string, string>,
  stamp: AccountReadStamp,
): void {
  if (isWebClientMode() || !isReadStillOwned(pinKey, stamp)) return;
  const current = labelsByPin.get(pinKey) ?? new Map<string, string>();
  for (const [id, label] of labels) current.set(id, label);
  labelsByPin.set(pinKey, current);
}

/**
 * The name for a step's account: the label the host put on the step (when it
 * sends one), then the names the editor read on this machine, then the plain
 * "a named account". Never the raw id.
 */
export function fallbackAccountLabeler(
  chain: AgentChatFallbackChain | null | undefined,
  pinKey: string | null | undefined,
  extra?: ReadonlyMap<string, string> | null,
): (instanceId: string) => string {
  const fromSteps = new Map<string, string>();
  for (const step of chain?.steps ?? []) {
    const label = step.accountLabel;
    if (step.account?.kind === "account" && label?.trim()) {
      fromSteps.set(step.account.instanceId, label.trim());
    }
  }
  const known = pinKey ? labelsByPin.get(pinKey) : undefined;
  return (instanceId) => fromSteps.get(instanceId)
    ?? extra?.get(instanceId)
    ?? known?.get(instanceId)
    ?? UNKNOWN_FALLBACK_ACCOUNT;
}
