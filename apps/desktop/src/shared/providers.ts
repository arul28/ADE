/**
 * The providers with a machine status probe, binary and auth resolvers, a
 * remediation row and SDK host-config rows (`providerStatusProbe.ts`,
 * `providerRemediation.ts`, `hostSessionConfig.ts`): 7 of the 13.
 *
 * `AgentChatProvider` widens to `string` for forward compatibility, which would
 * let a new provider be added with no row in any per-provider table. This narrow
 * union makes such an omission a compile error for the tables above: each is
 * declared `as const satisfies Record<ShippedProvider, …>`.
 *
 * Capability tables (steer, stop, goals, subagents, compaction, rewind, caller
 * MCP) are keyed on all 13 instead: `ProviderId` and the provider profiles in
 * `shared/providerCapabilities.ts`.
 */
export type ShippedProvider = "claude" | "codex" | "cursor" | "droid" | "opencode" | "pi" | "muse";

/**
 * The name a person reads for a shipped provider. Surfaces that show a provider
 * name use this row rather than a local table, so Muse is "Muse Code" everywhere.
 * Short chips that need a two-letter code keep their own code.
 */
export const PROVIDER_DISPLAY_NAME = {
  muse: "Muse Code",
} as const satisfies Partial<Record<ShippedProvider, string>>;

/** Muse's sign-in command as a person types it, for copy and the sign-in terminal. */
export const MUSE_LOGIN_COMMAND = "muse login";
