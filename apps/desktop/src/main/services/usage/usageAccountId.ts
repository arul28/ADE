import { usageAccountId } from "../../../shared/usageAccountId";

export { localUsageAccountId, usageAccountId } from "../../../shared/usageAccountId";

/**
 * The snapshot account of one provider instance: matched by provider and
 * instance id, or by its `<provider>:<instanceId>` id (an account whose
 * `instanceId` the snapshot left out). Undefined when the snapshot has none.
 */
export function findUsageAccount<T extends { id: string; provider: string; instanceId?: string | null }>(
  accounts: readonly T[] | null | undefined,
  provider: string,
  instanceId: string,
): T | undefined {
  const id = usageAccountId({ provider, instanceId });
  return accounts?.find((candidate) =>
    candidate.provider === provider && (candidate.instanceId === instanceId || candidate.id === id));
}

/**
 * The account id for one provider instance: the snapshot's own id when the
 * account is present, else the `<provider>:<instanceId>` rule. One helper so
 * the picker and the balance service cannot join a window to the wrong login.
 */
export function usageAccountIdForInstance(args: {
  provider: string;
  instanceId: string;
  accounts?: readonly { id: string; provider: string; instanceId?: string | null }[];
}): string {
  return findUsageAccount(args.accounts, args.provider, args.instanceId)?.id
    ?? usageAccountId({ provider: args.provider, instanceId: args.instanceId });
}
