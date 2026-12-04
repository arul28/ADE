import React, { createContext, useContext, useEffect, useMemo } from "react";
import { publishWebAccountMachineKeys } from "../../state/webAccountMachineKeys";
import type { AdeAccountForgottenMachine, AdeAccountMachine } from "../../../shared/types/account";
import type { BrowserAccountSnapshot } from "../account/client";
import type { FederatedWebAdapter } from "../adapter/federated";
import type {
  WebMachineSessionManager,
  WebMachineWorkspaceSnapshot,
} from "./WebMachineSessionManager";
import { mergeWebMachines, type WebMachineEntry } from "./webWorkspaceModel";
import type { OwnedLinkFailure } from "../shell/ownedLinkResolution";
import { BRAND } from "../../../shared/brand";

export type WebOwnedLinkState =
  | { status: "resolving"; message: string }
  | { status: "failed"; failure: OwnedLinkFailure };

export type WebWorkspaceContextValue = {
  account: BrowserAccountSnapshot;
  snapshot: WebMachineWorkspaceSnapshot;
  manager: WebMachineSessionManager;
  adapter: FederatedWebAdapter;
  connectingMachineKey: string | null;
  directoryLoading: boolean;
  notice: string | null;
  dismissNotice(): void;
  /**
   * The route for the link the visitor arrived with, once the project just
   * opened is the one it belongs to. A link owned by another machine or
   * project stays pending (null) instead of opening in the wrong place.
   */
  consumePendingProjectPath(): string | null;
  /**
   * Progress or failure of opening a link on the machine and project that own
   * it. Absent outside the hosted shell.
   */
  ownedLink?: WebOwnedLinkState | null;
  retryOwnedLink?(): void;
  dismissOwnedLink?(): void;
  signIn(): void;
  signOut(): Promise<void>;
  retryDirectory(): Promise<void>;
  connectAccountMachine(machine: AdeAccountMachine): Promise<string>;
  connectEnvironment(targetId: string): Promise<void>;
  /**
   * Connect whichever route a merged machine row has — saved browser pairing
   * first, account adoption otherwise — and resolve its live target id.
   */
  connectMachineEntry(machine: WebMachineEntry): Promise<string>;
  /**
   * Drop a machine's cached project catalogs from this browser, under every key
   * the machine may be stored against (see `webMachineCatalogKeys`).
   */
  forgetMachineCatalog(machineKeys: readonly string[]): void;
  renameMachine(machineKey: string, customName: string | null): Promise<void>;
  removeAccountMachine(machineKey: string): Promise<void>;
  /**
   * "Forget": hide an account machine from the list on every device (it stays
   * signed in), then drop this browser's environment and catalogs for it.
   * Optional until the hosted shell implements it.
   */
  forgetAccountMachine?(machineKey: string): Promise<void>;
  /** "Show again" for a forgotten machine. Optional until the hosted shell implements it. */
  showForgottenMachine?(machineKey: string): Promise<void>;
  /** Machines hidden with "Forget", newest first, from the last directory read. */
  forgottenMachines?: AdeAccountForgottenMachine[];
  forgetEnvironment(targetId: string): Promise<void>;
};

const WebWorkspaceContext = createContext<WebWorkspaceContextValue | null>(null);

export function WebWorkspaceProvider({
  value,
  children,
}: {
  value: WebWorkspaceContextValue;
  children: React.ReactNode;
}) {
  // Each connection's account machine key, for the copies lists (the same
  // computer from the account list and from a live connection is one computer).
  const accountMachineKeys = useMemo(() => {
    const machines = mergeWebMachines({
      accountMachines: value.account.machines,
      snapshot: value.snapshot,
      relayBaseUrls: value.account.relayBaseUrls,
      forgottenMachines: value.account.forgotten,
      removedMachines: value.account.removed,
    });
    return new Map(machines.flatMap((machine) => (
      machine.environment?.envId && machine.accountMachine?.machineKey
        ? [[machine.environment.envId, machine.accountMachine.machineKey] as const]
        : []
    )));
  }, [value.account.forgotten, value.account.machines, value.account.relayBaseUrls, value.account.removed, value.snapshot]);
  useEffect(() => publishWebAccountMachineKeys(accountMachineKeys), [accountMachineKeys]);
  return (
    <WebWorkspaceContext.Provider value={value}>
      {children}
    </WebWorkspaceContext.Provider>
  );
}

export function useWebWorkspace(): WebWorkspaceContextValue {
  const value = useContext(WebWorkspaceContext);
  if (!value) throw new Error(`Web workspace is not available outside ${BRAND.NAME} Web.`);
  return value;
}

/**
 * The workspace when there is one. Shared desktop components (the welcome page,
 * the top bar) render in both apps, so they ask instead of assuming.
 */
export function useOptionalWebWorkspace(): WebWorkspaceContextValue | null {
  return useContext(WebWorkspaceContext);
}

/**
 * The merged machine rows for the current workspace, or an empty list on the
 * desktop. Every surface that lists machines derives them the same way, so they
 * cannot disagree about which machines exist or what state they are in.
 */
export function useWebMachines(): WebMachineEntry[] {
  const workspace = useOptionalWebWorkspace();
  return useMemo(() => (
    workspace
      ? mergeWebMachines({
          accountMachines: workspace.account.machines,
          snapshot: workspace.snapshot,
          relayBaseUrls: workspace.account.relayBaseUrls,
          forgottenMachines: workspace.account.forgotten,
          removedMachines: workspace.account.removed,
        })
      : []
  ), [workspace]);
}
