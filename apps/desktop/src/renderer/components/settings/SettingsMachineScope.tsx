import React, { createContext, useContext } from "react";
import type { OpenProjectBinding } from "../../../shared/types";
import { THIS_MACHINE_ID, THIS_MACHINE_NAME } from "../../../shared/machineIdentity";

/**
 * How a settings page reaches its machine.
 *
 * - `this`: This computer through the tab's own binding. Preload calls go
 *   unpinned, and plain IPC reaches the same machine.
 * - `pinned`: any other case, including the tab's own machine when that is
 *   another computer. Every runtime call carries `binding`, so no call can fall
 *   through to plain IPC on This computer while the page names another one.
 */
export type SettingsMachineTarget =
  | { kind: "this" }
  | { kind: "pinned"; binding: OpenProjectBinding };

/**
 * Which machine a settings section under "Machines" reads from and writes to.
 *
 * The Settings page renders the same section components for every machine and
 * hands each subtree its machine through this context, the way
 * `ChatRuntimeScope` does for a chat.
 *
 * The one rule a section must keep: a plain-IPC call (one that is not a runtime
 * action) always reaches the main process of the computer ADE is running on.
 * It is only correct when `isThisMachine` is true. Everywhere else it would
 * read or write This computer's value while the page says another machine.
 */
export type SettingsMachineScope = {
  machineId: string;
  /** Absolute machine name. Never "remote". */
  machineName: string;
  /**
   * How runtime calls reach this machine. Null when none can (no checkout of
   * this repo is reachable): only sections that use plain IPC on This computer
   * are rendered then.
   */
  target: SettingsMachineTarget | null;
  /**
   * The pin for pin-aware preload calls, derived from `target`. It keeps its
   * identity while the machine's binding key is unchanged, so effects may key
   * on it (`useSettingsMachinePage`).
   */
  pin: OpenProjectBinding | null;
  /** The physical computer ADE runs on, the only one plain IPC reaches. */
  isThisMachine: boolean;
  /** The machine the project tab is bound to. */
  isActiveBinding: boolean;
  online: boolean;
  /**
   * How the project's own settings on this machine are reached (its copy of
   * this repository), when `target` is the machine route rather than that
   * copy. Unset when `target` is itself the copy; null when the machine has
   * no copy (`useSettingsProjectPin`).
   */
  projectTarget?: SettingsMachineTarget | null;
};

/** A scope whose `pin` always agrees with its `target`. */
export function settingsMachineScope(input: Omit<SettingsMachineScope, "pin">): SettingsMachineScope {
  return { ...input, pin: input.target?.kind === "pinned" ? input.target.binding : null };
}

/**
 * Outside the Machines group (and in tests) a section keeps its default:
 * unpinned calls against the tab's binding, IPC against this computer.
 */
const FALLBACK_SCOPE: SettingsMachineScope = settingsMachineScope({
  machineId: THIS_MACHINE_ID,
  machineName: THIS_MACHINE_NAME,
  target: { kind: "this" },
  isThisMachine: true,
  isActiveBinding: true,
  online: true,
});

const SettingsMachineScopeContext = createContext<SettingsMachineScope | null>(null);

export function SettingsMachineScopeProvider({
  scope,
  children,
}: {
  scope: SettingsMachineScope;
  children: React.ReactNode;
}) {
  return (
    <SettingsMachineScopeContext.Provider value={scope}>{children}</SettingsMachineScopeContext.Provider>
  );
}

export function useSettingsMachineScope(): SettingsMachineScope {
  return useContext(SettingsMachineScopeContext) ?? FALLBACK_SCOPE;
}

/** `?machine=` for the ADE Cloud place of Settings › Providers. Not a machine id. */
export const ADE_CLOUD_PLACE_ID = "ade-cloud";

/**
 * The search part (with its "?") of Settings › Providers › ADE Cloud.
 * `base` keeps the page's own params (the tab); without it the route opens
 * the Providers tab. `provider` opens one provider's page, `renew` the renew
 * sheet for one Claude pass.
 */
export function adeCloudSettingsSearch({ base, provider, renew }: { base?: URLSearchParams; provider?: string; renew?: string } = {}): string {
  const params = new URLSearchParams(base ?? { tab: "agents" });
  params.set("machine", ADE_CLOUD_PLACE_ID);
  if (provider) params.set("provider", provider);
  if (renew) params.set("renew", renew);
  params.delete("harnesses");
  return `?${params.toString()}`;
}

/**
 * What a Providers page is about:
 *  - `only`: the person's one computer, and everything about it.
 *  - `everywhere`: several computers. Each account once, with the computers it
 *    is on. Actions run on This computer (the scope above).
 *  - `computer`: one of several computers (`?machine=`), everything about it,
 *    shown as part of Machines.
 *  - `ade-cloud`: not a machine. The machine scope stays This computer's, so
 *    the account-wide calls of the page go through it.
 */
export type ProvidersPlace = "only" | "everywhere" | "computer" | "ade-cloud";

const ProvidersPlaceContext = createContext<ProvidersPlace>("only");

export function ProvidersPlaceProvider({ place, children }: { place: ProvidersPlace; children: React.ReactNode }) {
  return <ProvidersPlaceContext.Provider value={place}>{children}</ProvidersPlaceContext.Provider>;
}

export function useProvidersPlace(): ProvidersPlace {
  return useContext(ProvidersPlaceContext);
}
