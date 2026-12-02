import type { ChatProviderId } from "./types/chat";

/**
 * The words every per-provider capability table is written in
 * (`providerCapabilities.ts`, `providerCapabilityTables.ts`). Both modules
 * import from here, so neither imports the other's values at load.
 */
export type ProviderId = ChatProviderId;

/** How one capability is delivered on one provider and surface. */
export type Support<D extends object = {}> =
  | ({ level: "native"; via: string } & D)
  | ({ level: "daex"; via: string } & D)
  | ({ level: "partial"; via: string; gap: string } & D)
  | { level: "none"; reason: string };

/** True when the capability is offered at all (any level but `none`). */
export function isSupported(support: Support<object>): boolean {
  return support.level !== "none";
}

/** A capability that is not offered, with the reason written down. */
export const none = (reason: string) => ({ level: "none", reason }) as const;

/** The key a provider string is looked up under: trimmed and lower-cased. */
export function profileKey(provider: string | null | undefined): string {
  return String(provider ?? "").trim().toLowerCase();
}

/**
 * A provider's row in a per-provider table, or null when the provider has
 * none. `hasOwnProperty`, not a bare index: an inherited key ("constructor")
 * is a string a provider field could hold.
 */
export function providerRow<T>(
  table: Readonly<Record<ProviderId, T>>,
  provider: string | null | undefined,
): T | null {
  const key = profileKey(provider);
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key as ProviderId] : null;
}
