import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  ArrowRight,
  CaretRight,
  DeviceMobile,
  Desktop,
  DotsThreeVertical,
} from "@phosphor-icons/react";
import { MachineAvatar, machineFormFactor, machinePlatform } from "../remoteTargets/MachineIdentity";
import type {
  AdeAccountForgottenMachine,
  AdeAccountLocalMachineIdentity,
  AdeAccountMachineForgetResult,
  AdeAccountMachinePairingRepairResult,
  AdeAccountMachineRemovalResult,
  AdeAccountMachineUnforgetResult,
  AdeAccountThisComputerRemovalResult,
  MachineInventoryDetail,
} from "../../../shared/types";
import type { MachinePresence } from "../../../shared/types/power";
import {
  ACCOUNT_MACHINE_FORGET_CONFIRM_LABEL,
  ACCOUNT_MACHINE_MENU_LABELS,
  ACCOUNT_MACHINE_REMOVE_CONFIRM_LABEL,
  ACCOUNT_MACHINE_SHOW_AGAIN_LABEL,
  THIS_COMPUTER_REMOVE_CONFIRM,
  accountMachineDisplayName,
  accountMachineForgetConfirmBody,
  accountMachineForgetConfirmTitle,
  accountMachineForgottenToast,
  accountMachineRemovalConfirmBody,
  accountMachineRemoveConfirmTitle,
  accountMachineRemovedToast,
  accountMachineRowLabel,
  accountMachineShownAgainToast,
  forgottenAccountMachinesHeading,
  forgottenThisComputerNotice,
  SHOW_IN_MY_MACHINES_LABEL,
} from "../../../shared/accountDirectory";
import { showToast } from "../app/toast/toastStore";
import { useScoutsLivingOnDeviceWarning } from "../../state/botsStore";
import type { ThisMachineRefusal } from "../../../shared/accountMachineRefusal";
import {
  NO_CONNECTED_MACHINE_IDS,
  accountMachinePresence,
  connectedMachineIds,
  isMachineConnected,
  machineIsAwake,
  machineStatusLine,
  type ConnectedMachineIds,
} from "../../../shared/machinePresence";
import { THIS_MACHINE_NAME } from "../../../shared/machineIdentity";
import {
  COLORS,
  MONO_FONT,
  outlineButton,
} from "../lanes/laneDesignTokens";
import {
  accountSessionState,
  invalidateAccountMachines,
  publishAccountMachines,
  useAccountStatus,
  type AdeAccountMachine,
  type AdeAccountMachinesResult,
  type AdeAccountSessionState,
  type AdeAccountStatus,
} from "../../lib/account";
import { describeThisComputerRefusal, formatRemovalDate } from "../../lib/thisComputerRefusal";
import { useReconnectThisComputer } from "../../hooks/useReconnectThisComputer";
import { useThisComputerRefusal } from "../../hooks/useThisComputerRefusal";
import { readReconnectFlow, subscribeReconnectFlow } from "../../lib/reconnectThisComputer";
import {
  formatMachineEndpoint,
  formatThisComputerVersion,
  relativeLastSeenPhrase,
} from "../remoteTargets/remoteMachineModel";
import { openConnectionsPanel } from "../../lib/connectionsPanel";
import { isWebClientMode } from "../../lib/webClientMode";
import { useClampedFixedPosition } from "../../hooks/useClampedFixedPosition";
import { CustomToolMark } from "../shared/CustomToolMark";
import { ProviderLogo } from "../shared/ProviderLogos";
import { providerGroupLabel, type ProviderGroupKey } from "../../../shared/modelCatalog";
import { Banner } from "../ui/notice/Banner";
import { ModernRows, ModernSection } from "../settings/primitives";
import { RoutePills } from "./MachineRoutes";
import { routesAvailable, useMachineRoutesControl } from "./useMachineRoutes";
import { machineRouteItems } from "./machineRouteModel";
import { isAdeCloudComputer, useAdeCloudLaneComputers } from "../../state/adeCloudLaneIndex";
import { useAdeCloudEnabled } from "../../state/cloudAccess";
import { ADE_CLOUD_MACHINE_ID, ADE_CLOUD_NAME } from "../../../shared/adeCloudMachine";
import "./accountPage.css";
import { MachineNeedsUpdate } from "../remoteTargets/MachineNeedsUpdate";
import { isMachineNeedsUpdateError } from "../../../shared/codedError";
import { ipcErrorMessage } from "../../lib/format";
import { machineWipeConfirmBody } from "../../../shared/machineWipe";
import { MachineWipeRows } from "./MachineWipeRows";

/** The quiet heading over one column of a machine's expanded inventory. */
function InventoryGroupLabel({ children }: { children: React.ReactNode }) {
  return <div className="kit-eyebrow ade-acct-inventory-label">{children}</div>;
}

function InventoryEmpty({ children }: { children: React.ReactNode }) {
  return <div className="ade-acct-inventory-empty">{children}</div>;
}

/** "Droid", "GitHub Copilot"; a provider this build has no group for keeps its id, capitalised. */
function providerLabel(provider: string): string {
  const label = providerGroupLabel(provider as ProviderGroupKey) as string | undefined;
  if (label) return label;
  return provider.length > 0 ? provider[0].toUpperCase() + provider.slice(1) : provider;
}

function modelCountLabel(count: number): string | null {
  return count > 0 ? `${count} ${count === 1 ? "model" : "models"}` : null;
}

/**
 * Everything signed in on one computer, as one list: each provider with the
 * accounts it holds, then the Custom presets saved on the account. A provider
 * signed in through its own CLI or OpenCode is listed too, not only the ones
 * with an account saved in ADE.
 */
function SignedInList({ detail }: { detail: MachineInventoryDetail }) {
  if (detail.providers.length === 0 && detail.presets.length === 0) {
    return <InventoryEmpty>Nothing signed in on this computer yet.</InventoryEmpty>;
  }
  return (
    <ul className="ade-acct-signed">
      {detail.providers.map((provider) => {
        const accounts = provider.accounts.map((account) => ({
          key: account.instanceId,
          who: account.email || account.label,
          meta: [account.plan, account.isDefault && provider.accounts.length > 1 ? "Default" : null].filter(Boolean).join(" · "),
        }));
        return (
          <li key={provider.provider} className="ade-acct-signed-row" data-machine-inventory-provider={provider.provider}>
            <span className="ade-acct-signed-mark"><ProviderLogo family={provider.provider} size={15} /></span>
            <span className="ade-acct-signed-name">{providerLabel(provider.provider)}</span>
            <span className="ade-acct-signed-who">
              {accounts.length === 0 ? <span className="ade-acct-signed-dim">Signed in</span> : accounts.map((account) => (
                <span key={account.key} className="ade-acct-signed-account">
                  {account.who}
                  {account.meta ? <span className="ade-acct-signed-dim"> · {account.meta}</span> : null}
                </span>
              ))}
            </span>
            <span className="ade-acct-signed-count kit-num">{modelCountLabel(provider.modelCount)}</span>
          </li>
        );
      })}
      {detail.presets.map((preset) => (
        <li key={preset.id} className="ade-acct-signed-row" data-custom>
          <span className="ade-acct-signed-mark"><CustomToolMark size={15} /></span>
          <span className="ade-acct-signed-name">{preset.name}</span>
          <span className="ade-acct-signed-who">
            <span className="ade-acct-signed-account">
              <ProviderLogo family={preset.harness} size={11} />
              {providerLabel(preset.harness)} · {preset.model}
            </span>
          </span>
          <span className="ade-acct-signed-count">
            {preset.bound ? <span className="kit-tag">Custom</span> : <span className="kit-tag" data-tone="warn">Not set up here</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
import { useBrainRepair } from "../../hooks/useBrainRepair";
import { BrainRepairButton } from "../settings/BrainRepairButton";
import { Dialog } from "../ui/dialog";
import { ViewportOverlayHost } from "../ui/ViewportOverlayHost";
import {
  useOptionalWebWorkspace,
  useWebMachines,
} from "../../webclient/workspace/WebWorkspaceContext";
import {
  WEB_MACHINE_DOT_COLOR,
  webMachineCatalogKeys,
  webMachineRosterSummary,
  webMachineRowStatusLine,
  webMachineRowLabel,
  type WebMachineEntry,
} from "../../webclient/workspace/webWorkspaceModel";
import { BRAND } from "../../../shared/brand";

const MACHINES_REFRESH_MS = 30_000;
/** Settings anchor for this card; the manifest entry `account.computers` points here. */
const YOUR_COMPUTERS_SETTINGS_ANCHOR = "account-computers";
/**
 * The ADE iPhone app holds live connections to at most this many computers at
 * once. Keep in step with the iOS fleet limit (`MachineFleet.liveMachineLimit`).
 */
const MOBILE_LIVE_MACHINE_LIMIT = 8;
const ACCOUNT_MENU_WIDTH = 200;

type AccountBridge = {
  listMachines: () => Promise<AdeAccountMachinesResult>;
  getLocalMachineIdentity: () => Promise<AdeAccountLocalMachineIdentity>;
  removeMachine: (machineKey: string) => Promise<AdeAccountMachineRemovalResult>;
  wipeMachine: (machineKey: string) => Promise<AdeAccountMachineRemovalResult>;
  forgetMachine: (machineKey: string) => Promise<AdeAccountMachineForgetResult>;
  unforgetMachine: (machineKey: string) => Promise<AdeAccountMachineUnforgetResult>;
  removeThisComputer: () => Promise<AdeAccountThisComputerRemovalResult>;
  repairMachinePairing: () => Promise<AdeAccountMachinePairingRepairResult>;
  renameMachine: (
    machineKey: string,
    customName: string | null,
  ) => Promise<AdeAccountMachine>;
  getMachineInventory?: (machineKey?: string) => Promise<MachineInventoryDetail>;
  signOut: () => Promise<AdeAccountStatus>;
};

function accountBridge(): Partial<AccountBridge> | undefined {
  return (window.ade as typeof window.ade & { account?: Partial<AccountBridge> }).account;
}

// ---------------------------------------------------------------------------
// Confirmation sheet — a calm modal consistent with the settings surface.
// ---------------------------------------------------------------------------

export function ConfirmSheet({
  title,
  body,
  confirmLabel,
  danger,
  busy,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
      title={title}
      description={<span style={{ whiteSpace: "pre-line" }}>{body}</span>}
      tone={danger ? "error" : "accent"}
      size="sm"
      hideClose
      dismissible={!busy}
      // The sheet owns Escape; the account page behind it must not also see it.
      onEscapeKeyDown={(event) => event.stopPropagation()}
      actions={[
        { label: "Cancel", onClick: onCancel, disabled: busy, variant: "secondary" },
        { label: confirmLabel, onClick: onConfirm, busy, autoFocus: true, variant: "solid" },
      ]}
    />
  );
}

/**
 * Body copy when this computer is missing from the account directory.
 *
 * Absence alone is not proof of removal: a publish gap, a split sync listener,
 * or an expired sign-in all produce the same empty row. Only the directory's
 * own refusal, read from this machine's publisher health, lets the card say
 * "removed" and name the date.
 */
export function describeThisComputerMissing(
  sessionState: AdeAccountSessionState,
  refusal: ThisMachineRefusal | null = null,
): {
  title: string;
  body: string;
} {
  if (sessionState === "active" && refusal) {
    const copy = describeThisComputerRefusal(refusal);
    return { title: copy.title, body: copy.detail };
  }
  const title = "This computer isn't on your account";
  switch (sessionState) {
    case "expired":
      return {
        title,
        body: `This computer's ${BRAND.NAME} sign-in expired, so it stopped publishing itself to your account. Sign in again, then choose Reconnect this computer. If the row still doesn't come back, Repair restarts ${BRAND.NAME}'s background service on this computer.`,
      };
    case "unreadable":
      return {
        title,
        body: `${BRAND.NAME} can't read this computer's sign-in, so it isn't publishing itself. Repair the stored sign-in, then Reconnect.`,
      };
    case "signed_out":
    case "active":
      return {
        title,
        body: `This computer isn't listed on your account, so it isn't sharing Activity and your other computers can't reach it. That can happen if it was removed, or if ${BRAND.NAME} on this computer stopped publishing. Reconnect puts it back. If it still doesn't stick, Repair restarts ${BRAND.NAME}'s background service here, then try Reconnect again.`,
      };
    default: {
      const _exhaustive: never = sessionState;
      return _exhaustive;
    }
  }
}

function machineRouteHint(machine: AdeAccountMachine): string | null {
  const endpoint = machine.reachableEndpoints[0];
  if (!endpoint) return null;
  // Beginners never need the relay URL; the word is enough.
  if (endpoint.kind === "relay") return "Relay";
  return formatMachineEndpoint(endpoint);
}

function lastSeenLabel(lastSeenAt: number | null): string {
  const phrase = relativeLastSeenPhrase(lastSeenAt);
  return phrase ? `Last seen ${phrase}` : "Never seen";
}

// ---------------------------------------------------------------------------
// Signed-in: Your computers — the account directory, this computer pinned first.
// ---------------------------------------------------------------------------

type ComputerDisplayRow = {
  key: string;
  /** The machine's own name, for rename fields and accessible labels. */
  name: string;
  /** What the row shows: the name plus the install, as "MacBook Pro · ADE Alpha". */
  label: string;
  /** The install's ADE home, shown on hover. */
  adeHome: string | null;
  thisMac: boolean;
  rememberedOnly: boolean;
  /** This computer holds a live runtime channel to it right now. */
  connected: boolean;
  /**
   * Reachable right now. The lit dot, the status line's colour, and the card's
   * "N online" count all read this one value, so no part of a row can call a
   * machine awake while another part of it says "Asleep".
   */
  awake: boolean;
  /** Null for a hosted web row, which has no directory presence to state. */
  presence: MachinePresence | null;
  statusColor: string;
  statusLine: string | null;
  accountMachine: AdeAccountMachine | null;
  environmentEnvId: string | null;
  catalogKeys: string[];
};

type MachineInventoryViewState =
  | { status: "loading" }
  | { status: "ready"; detail: MachineInventoryDetail }
  | { status: "error"; message: string; needsUpdate?: boolean };

/**
 * The row's second line, and the ONE place this list decides it.
 *
 * `machineStatusLine` answers for everything except an offline machine, where
 * it can only say the word "Offline" — and "Last seen 3 days ago" answers the
 * question a reader of that row actually has. The remote-targets list makes the
 * same call (`AccountMachineRow`), and the two lists describing one machine
 * differently is worse than either wording.
 */
function accountMachineStatusLine(
  machine: AdeAccountMachine,
  presence: MachinePresence,
): string | null {
  if (presence === "offline") return lastSeenLabel(machine.lastSeenAt);
  // `connected` is the only presence whose word is empty, so this falls back to
  // the route only for a connected machine that reported no power — never to a
  // last-seen time we are in the middle of disproving.
  return machineStatusLine(machine, { presence }) ?? machineRouteHint(machine);
}

function displayRowFromAccountMachine(
  machine: AdeAccountMachine,
  thisMac: boolean,
  connected: boolean,
): ComputerDisplayRow {
  // Presence, then power, then the route. A sleeping laptop says "Asleep · 82%
  // battery" rather than a route hint that has not been dialable for an hour.
  const presence = accountMachinePresence(machine, { connected });
  const awake = machineIsAwake(presence);
  const name = accountMachineDisplayName(machine) ?? "Unnamed computer";
  return {
    key: machine.machineKey,
    name,
    label: accountMachineRowLabel(machine) ?? name,
    adeHome: machine.adeHome ?? null,
    thisMac,
    rememberedOnly: false,
    connected: presence === "connected",
    awake,
    presence,
    statusColor: awake ? COLORS.success : COLORS.textDim,
    statusLine: thisMac ? null : accountMachineStatusLine(machine, presence),
    accountMachine: machine,
    environmentEnvId: null,
    catalogKeys: [],
  };
}

function displayRowFromWebMachine(machine: WebMachineEntry): ComputerDisplayRow {
  return {
    key: machine.key,
    name: machine.name,
    label: webMachineRowLabel(machine),
    adeHome: machine.accountMachine?.adeHome ?? null,
    thisMac: false,
    rememberedOnly: machine.rememberedOnly,
    // Hosted web rows keep their own vocabulary in `webMachineRowStatusLine`;
    // they do not borrow the desktop's live-channel mark.
    connected: false,
    awake: machine.status === "live",
    presence: null,
    statusColor: WEB_MACHINE_DOT_COLOR[machine.status],
    statusLine: webMachineRowStatusLine(machine),
    accountMachine: machine.accountMachine,
    environmentEnvId: machine.environment?.envId ?? null,
    catalogKeys: webMachineCatalogKeys(machine),
  };
}

/**
 * The sign-in link, shown only when ADE could not open the browser for the
 * reconnect's "Confirm it's you" step. The prompt copy tells the person to
 * confirm in their browser; with no browser open, this is the page to go to.
 */
function useSignInLinkFallbackUrl(): string | null {
  const { signInPrompt } = useSyncExternalStore(subscribeReconnectFlow, readReconnectFlow);
  if (!signInPrompt || signInPrompt.browserOpened !== false) return null;
  return signInPrompt.verificationUriComplete ?? signInPrompt.verificationUri ?? null;
}

function SignInLinkFallback({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [url]);
  const write = window.ade?.app?.writeClipboardText;
  return (
    <div style={{ marginTop: 6 }}>
      <div style={{ fontFamily: MONO_FONT, fontSize: 11, color: COLORS.textSecondary, wordBreak: "break-all" }}>
        {url}
      </div>
      {write ? (
        <button
          type="button"
          onClick={() => {
            void write(url)
              .then(() => setCopied(true))
              .catch(() => {});
          }}
          style={outlineButton({ height: 26, fontSize: 11, padding: "0 10px", marginTop: 6 })}
        >
          {copied ? "Copied" : "Copy link"}
        </button>
      ) : null}
    </div>
  );
}

export function YourMacsCard({
  between,
}: {
  /** Placed between Your computers and Connections (the update section). */
  between?: ReactNode;
} = {}) {
  const webMode = isWebClientMode();
  const workspace = useOptionalWebWorkspace();
  const webMachines = useWebMachines();
  const usingWorkspaceRoster = webMode && workspace != null;
  const { status } = useAccountStatus();
  const { refusal, forgottenAt, refresh: refreshRefusal } = useThisComputerRefusal();
  // Hidden with "Forget" from another device: still signed in, off the list.
  const forgottenCopy = forgottenAt != null && !refusal
    ? { title: forgottenThisComputerNotice(formatRemovalDate(new Date(forgottenAt).toISOString())), body: "" }
    : null;
  const missingCopy = forgottenCopy ?? describeThisComputerMissing(accountSessionState(status), refusal);
  const [result, setResult] = useState<AdeAccountMachinesResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [localIdentity, setLocalIdentity] = useState<AdeAccountLocalMachineIdentity | null>(null);
  const [connectedIds, setConnectedIds] = useState<ConnectedMachineIds>(
    () => NO_CONNECTED_MACHINE_IDS,
  );
  // Machine keys this window reaches through ADE Relay, so turning the relay
  // off there can warn that this very connection will drop.
  const [relayRoutedKeys, setRelayRoutedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<AdeAccountMachine | null>(null);
  const pendingRemovalScoutWarning = useScoutsLivingOnDeviceWarning(pendingRemoval?.deviceId);
  const [pendingWipe, setPendingWipe] = useState<AdeAccountMachine | null>(null);
  const [pendingForget, setPendingForget] = useState<ComputerDisplayRow | null>(null);
  // "Forget…" on an account row (hides it on every device; it stays signed in),
  // and "Sign out and remove…" on this computer.
  const [pendingAccountForget, setPendingAccountForget] = useState<AdeAccountMachine | null>(null);
  const [pendingThisRemoval, setPendingThisRemoval] = useState(false);
  const [forgottenOpen, setForgottenOpen] = useState(false);
  const [showingAgainKey, setShowingAgainKey] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);
  // This computer's own ADE version facts, from `app.getInfo` — the same source
  // the Connections pane reads, so the two surfaces cannot name it differently.
  const [localAppInfo, setLocalAppInfo] = useState<{
    packageVersion: string | null;
    channel: string | null;
    brainVersion: string | null;
  } | null>(null);
  const [expandedMachineKey, setExpandedMachineKey] = useState<string | null>(null);
  const [inventoryByMachine, setInventoryByMachine] = useState<Record<string, MachineInventoryViewState>>({});
  // Returns what it loaded as well as storing it: the reconnect flow reports
  // its outcome from the directory's own answer, and reading it back out of
  // state would race the render that has not happened yet.
  const load = useCallback(async (): Promise<AdeAccountMachinesResult> => {
    const api = accountBridge();
    const unavailable: AdeAccountMachinesResult = {
      state: "unavailable",
      machines: [],
      message: null,
    };
    if (!api?.listMachines) {
      setResult(unavailable);
      setLoading(false);
      return unavailable;
    }
    try {
      const next = await api.listMachines();
      setResult(next);
      // Warm the shared cache so the Connections popover opens with this list
      // instead of racing its own cold fetch.
      publishAccountMachines(next);
      return next;
    } catch {
      setResult(unavailable);
      return unavailable;
    } finally {
      setLoading(false);
    }
  }, []);

  const repair = useBrainRepair(() => {
    invalidateAccountMachines();
    void load();
  });

  // Identify this computer once so it can be pinned and shielded from removal.
  useEffect(() => {
    let cancelled = false;
    const api = accountBridge();
    void api
      ?.getLocalMachineIdentity?.()
      .then((identity) => {
        if (!cancelled) setLocalIdentity(identity);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // This computer's ADE version, refreshed on focus: an update or a brain
  // restart can change it while the page is open.
  useEffect(() => {
    let cancelled = false;
    const read = () => {
      const infoPromise = window.ade?.app?.getInfo?.();
      if (!infoPromise) return;
      void infoPromise
        .then((info) => {
          if (cancelled || !info) return;
          setLocalAppInfo({
            packageVersion: info.appVersion ?? null,
            channel: info.packageChannel ?? null,
            brainVersion: info.localRuntime?.versionSkew?.runtimeVersion ?? null,
          });
        })
        .catch(() => {});
    };
    read();
    window.addEventListener("focus", read);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", read);
    };
  }, []);

  // Load now, then keep fresh while visible and on window focus.
  // Hosted web already owns the directory snapshot in the workspace; polling
  // listMachines here would refresh the card without updating the chip.
  const retryDirectory = workspace?.retryDirectory;
  useEffect(() => {
    // "While visible" is literal. Nothing on this card can be seen while the
    // window is hidden, and returning to it fires `visibilitychange`, so a
    // backgrounded app stops asking the account directory every 30 seconds
    // instead of refreshing a card nobody is looking at. Matches the gate
    // `renderer/lib/laneDevServers.ts` already uses for its re-check.
    const whileVisible = (run: () => void) => () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      run();
    };
    if (usingWorkspaceRoster && retryDirectory) {
      const refresh = whileVisible(() => void retryDirectory());
      refresh();
      const interval = window.setInterval(refresh, MACHINES_REFRESH_MS);
      window.addEventListener("focus", refresh);
      document.addEventListener("visibilitychange", refresh);
      return () => {
        window.clearInterval(interval);
        window.removeEventListener("focus", refresh);
        document.removeEventListener("visibilitychange", refresh);
      };
    }
    const refresh = whileVisible(() => void load());
    refresh();
    const interval = window.setInterval(refresh, MACHINES_REFRESH_MS);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load, retryDirectory, usingWorkspaceRoster]);

  const isThisMac = useCallback(
    (machine: AdeAccountMachine): boolean => {
      if (!localIdentity) return false;
      if (machine.machineKey === localIdentity.machineKey) return true;
      return Boolean(machine.deviceId) && machine.deviceId === localIdentity.deviceId;
    },
    [localIdentity],
  );

  // Which of these computers this one is actually talking to right now.
  //
  // Pushed by the main process rather than polled: a live channel is the one
  // presence signal that changes the instant it changes, and a row that says
  // "Online" about a machine we hold open is the same class of lie this branch
  // exists to remove. Absent bridge (hosted web) means no channel, not unknown.
  useEffect(() => {
    const api = (window.ade as typeof window.ade | undefined)?.remoteRuntime;
    if (!api?.getConnectionSnapshot) return;
    let cancelled = false;
    const apply = (connections: Parameters<typeof connectedMachineIds>[0]) => {
      if (cancelled) return;
      setConnectedIds(connectedMachineIds(connections));
      setRelayRoutedKeys(new Set((connections ?? []).flatMap((entry) => {
        const machineKey = entry.target.pairedMachine?.machineKey?.trim();
        return entry.state === "connected" && entry.route?.kind === "relay" && machineKey ? [machineKey] : [];
      })));
    };
    void api
      .getConnectionSnapshot()
      .then((snapshot) => apply(snapshot.connections))
      .catch(() => {});
    const unsubscribe = api.onConnectionSnapshotChanged?.((snapshot) => apply(snapshot.connections));
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);

  // ADE Cloud's computers are one machine here: one ADE Cloud row, never a row per computer.
  const cloudIndex = useAdeCloudLaneComputers();
  const adeCloudShown = useAdeCloudEnabled();
  const machines = useMemo(() => {
    const list = (result?.machines ?? []).filter((machine) =>
      !isAdeCloudComputer({ machineKey: machine.machineKey, hostname: machine.name }, cloudIndex));
    // Pin this computer first; keep directory order otherwise.
    return list.sort((a, b) => (isThisMac(b) ? 1 : 0) - (isThisMac(a) ? 1 : 0));
  }, [result?.machines, isThisMac, cloudIndex]);

  // Computers this account signed out and wiped (desktop reads; the web roster has none).
  const wipes = usingWorkspaceRoster ? [] : result?.wipes ?? [];

  const ownWebMachines = useMemo(
    () => webMachines.filter((machine) => !isAdeCloudComputer({ machineKey: machine.accountMachine?.machineKey ?? null, hostname: machine.accountMachine?.name ?? null }, cloudIndex)),
    [cloudIndex, webMachines],
  );

  const rows = useMemo<ComputerDisplayRow[]>(() => {
    if (usingWorkspaceRoster) return ownWebMachines.map(displayRowFromWebMachine);
    return machines.map((machine) =>
      displayRowFromAccountMachine(
        machine,
        isThisMac(machine),
        isMachineConnected(machine, connectedIds),
      ),
    );
  }, [connectedIds, isThisMac, machines, ownWebMachines, usingWorkspaceRoster]);

  const reloadMachines = useCallback(async () => {
    invalidateAccountMachines();
    await load();
  }, [load]);
  const routes = useMachineRoutesControl({
    enabled: !webMode && routesAvailable(),
    rows,
    machines,
    relayRoutedKeys,
    reloadMachines,
  });

  const onExpandRoutes = routes.onExpand;

  // Counted off the rows' own resolved presence, never the raw directory flag:
  // a machine that announced a suspend is still inside the 150-second online
  // window, so counting it here would put "2 online" above a row saying Asleep.
  const onlineCount = rows.filter((row) => row.awake).length;

  const toggleMachineInventory = useCallback(async (row: ComputerDisplayRow) => {
    const machine = row.accountMachine;
    if (!machine) return;
    if (expandedMachineKey === machine.machineKey) {
      setExpandedMachineKey(null);
      return;
    }
    setExpandedMachineKey(machine.machineKey);
    onExpandRoutes(row);
    const existing = inventoryByMachine[machine.machineKey];
    if (existing?.status === "ready" || existing?.status === "loading") return;
    // Two different reasons, two different sentences. A machine that is awake
    // and simply not connected FROM HERE was being told it was offline, one
    // line under its own green "Online" — and the honest sentence also names
    // the fix, which the offline one cannot.
    if (!machine.online || row.presence === "offline") {
      setInventoryByMachine((previous) => ({
        ...previous,
        [machine.machineKey]: { status: "error", message: "Details unavailable while offline." },
      }));
      return;
    }
    if (!row.thisMac && !row.connected) {
      setInventoryByMachine((previous) => ({
        ...previous,
        [machine.machineKey]: { status: "error", message: "Connect to this computer to see what it has installed." },
      }));
      return;
    }
    const api = accountBridge();
    if (!api?.getMachineInventory) {
      setInventoryByMachine((previous) => ({
        ...previous,
        [machine.machineKey]: { status: "error", message: "Details unavailable right now." },
      }));
      return;
    }
    setInventoryByMachine((previous) => ({
      ...previous,
      [machine.machineKey]: { status: "loading" },
    }));
    try {
      const detail = await api.getMachineInventory(row.thisMac ? undefined : machine.machineKey);
      setInventoryByMachine((previous) => ({
        ...previous,
        [machine.machineKey]: { status: "ready", detail },
      }));
    } catch (error) {
      setInventoryByMachine((previous) => ({
        ...previous,
        [machine.machineKey]: {
          status: "error",
          message: ipcErrorMessage(error) || "Details unavailable right now.",
          needsUpdate: isMachineNeedsUpdateError(error),
        },
      }));
    }
  }, [expandedMachineKey, inventoryByMachine, onExpandRoutes]);

  /**
   * Is THIS computer missing from its own account directory?
   *
   * A connected machine republishes itself every 60 seconds. A directory that
   * answers `ok` without a row for this machine can mean removal — or a publish
   * gap (expired sign-in, split sync listener, skipped publisher). `machineKey`
   * is checked for emptiness because the hosted web adapter reports a blank
   * identity, and a browser is a controller rather than a directory machine:
   * without this, the banner would fire on every web session and offer a repair
   * no browser can perform.
   */
  const thisMachineMissing =
    !webMode
    && result?.state === "ok"
    && Boolean(localIdentity?.machineKey)
    && !machines.some((candidate) => isThisMac(candidate));

  // The same flow the shell banner and the Connections pane run. This card
  // passes its own loader so the list refreshes in the same step.
  const reconnectFlow = useReconnectThisComputer({
    reloadMachines: load,
    isThisMac,
    onSettled: refreshRefusal,
  });
  const canReconnect = reconnectFlow.available;
  const { reconnecting, outcome: reconnectOutcome } = reconnectFlow;
  const showReconnectRow = (thisMachineMissing || refusal != null) && canReconnect;
  // The card keeps its own idle label: it offers the same button whether the
  // directory refused this computer or only stopped listing it.
  const reconnectAction = reconnectFlow.view({
    label: forgottenCopy ? SHOW_IN_MY_MACHINES_LABEL : "Reconnect this computer",
    detail: missingCopy.body || undefined,
  });
  const signInLinkUrl = useSignInLinkFallbackUrl();
  const thisComputerVersion = useMemo(
    () =>
      formatThisComputerVersion({
        brainVersion: localAppInfo?.brainVersion,
        packageVersion: localAppInfo?.packageVersion,
        channel: localAppInfo?.channel,
      }),
    [localAppInfo],
  );

  // The ⋮ menu is rendered in a fixed portal so it can never be clipped by, or
  // stack behind, the cards that follow this one (same approach as `ui/AnchoredMenu`).
  const { ref: menuRef, position: menuPosition } = useClampedFixedPosition(menuAnchor, openMenuKey);
  const menuItemRef = useRef<HTMLButtonElement | null>(null);
  const menuTriggerRef = useRef<HTMLElement | null>(null);
  const openMenuRow = useMemo(
    () => rows.find((row) => row.key === openMenuKey) ?? null,
    [openMenuKey, rows],
  );
  const openMenuMachine = openMenuRow?.accountMachine ?? null;
  const closeMenu = useCallback(() => {
    const trigger = menuTriggerRef.current;
    setOpenMenuKey(null);
    setMenuAnchor(null);
    menuTriggerRef.current = null;
    if (trigger?.isConnected) trigger.focus();
  }, []);
  const openMenu = useCallback((machineKey: string, anchorEl: HTMLElement) => {
    const rect = anchorEl.getBoundingClientRect();
    menuTriggerRef.current = anchorEl;
    setMenuAnchor({ x: rect.right - ACCOUNT_MENU_WIDTH, y: rect.bottom + 4 });
    setOpenMenuKey(machineKey);
  }, []);

  useEffect(() => {
    if (openMenuKey) menuItemRef.current?.focus();
  }, [openMenuKey]);

  const startRename = useCallback((machine: AdeAccountMachine) => {
    setRenameError(null);
    setRenameValue(accountMachineDisplayName(machine) ?? "");
    setRenamingKey(machine.machineKey);
  }, []);

  const cancelRename = useCallback(() => {
    setRenamingKey(null);
    setRenameError(null);
  }, []);

  /**
   * `customName === null` clears the override and falls back to the hostname —
   * the same contract the Connections panel's rename uses, so a machine renamed
   * here and a machine renamed there cannot end up in different states.
   */
  const saveRename = useCallback(
    async (machine: AdeAccountMachine, customName?: string | null) => {
      const nextName = customName === undefined ? renameValue.trim() : customName;
      if (nextName !== null && !nextName) return;
      setRenameBusy(true);
      setRenameError(null);
      try {
        if (workspace) {
          await workspace.renameMachine(machine.machineKey, nextName);
        } else {
          const api = accountBridge();
          if (!api?.renameMachine) return;
          await api.renameMachine(machine.machineKey, nextName);
          await load();
        }
        setRenamingKey(null);
      } catch (err) {
        setRenameError(
          ipcErrorMessage(err) || "Couldn't rename this computer.",
        );
      } finally {
        setRenameBusy(false);
      }
    },
    [load, renameValue, workspace],
  );

  let summary: string;
  if (usingWorkspaceRoster) {
    if (workspace.directoryLoading && webMachines.length === 0) summary = "Checking your computers…";
    else if (workspace.account.state === "signed_in") summary = webMachineRosterSummary(ownWebMachines);
    else if (workspace.account.state === "unconfigured") summary = "The account directory isn't set up yet";
    else if (workspace.account.state === "signed_out" || workspace.account.state === "auth_expired") {
      summary = "Sign in to see your computers";
    } else summary = "Can't reach the account directory";
  } else if (loading && !result) summary = "Checking your computers…";
  else if (result?.state === "ok") {
    summary =
      machines.length === 0
        ? "No computers connected yet"
        : `${onlineCount} of ${machines.length} online.`;
  } else if (result?.state === "not_configured") {
    summary = "The account directory isn't set up yet";
  } else if (result?.state === "signed_out") {
    summary = "Sign in to see your computers";
  } else {
    summary = "Can't reach the account directory";
  }

  const confirmRemoval = useCallback(async () => {
    const target = pendingRemoval;
    if (!target) {
      setPendingRemoval(null);
      return;
    }
    setRemoving(true);
    setRemoveError(null);
    try {
      if (workspace) {
        await workspace.removeAccountMachine(target.machineKey);
      } else {
        const api = accountBridge();
        if (!api?.removeMachine) {
          setPendingRemoval(null);
          return;
        }
        await api.removeMachine(target.machineKey);
        invalidateAccountMachines();
        await load();
      }
      setPendingRemoval(null);
      showToast({ tone: "success", title: accountMachineRemovedToast(accountMachineDisplayName(target)) });
    } catch (err) {
      setRemoveError(ipcErrorMessage(err) || "Couldn't remove that computer from your account.");
    } finally {
      setRemoving(false);
    }
  }, [load, pendingRemoval, workspace]);

  // "Sign out and wipe": the server revokes now and the computer wipes itself
  // when it is next online. Desktop only; the hosted web client has no bridge.
  const canWipe = !workspace && typeof accountBridge()?.wipeMachine === "function";
  const confirmWipe = useCallback(async () => {
    const target = pendingWipe;
    const api = accountBridge();
    if (!target || !api?.wipeMachine) {
      setPendingWipe(null);
      return;
    }
    setRemoving(true);
    setRemoveError(null);
    try {
      await api.wipeMachine(target.machineKey);
      invalidateAccountMachines();
      await load();
      setPendingWipe(null);
    } catch (err) {
      // Close the dialog first: its own body has no error line, and the
      // banner behind it is where the reason (or the Activity retry) shows.
      setPendingWipe(null);
      setRemoveError(ipcErrorMessage(err) || "Couldn't sign that computer out.");
    } finally {
      setRemoving(false);
    }
  }, [load, pendingWipe]);

  // "Forget…": one account call (no pin). The hosted shell also drops this
  // browser's environment and catalogs for it.
  const confirmAccountForget = useCallback(async () => {
    const target = pendingAccountForget;
    if (!target) return;
    setRemoving(true);
    setRemoveError(null);
    try {
      if (workspace) {
        if (!workspace.forgetAccountMachine) {
          setPendingAccountForget(null);
          return;
        }
        await workspace.forgetAccountMachine(target.machineKey);
      } else {
        const api = accountBridge();
        if (!api?.forgetMachine) {
          setPendingAccountForget(null);
          return;
        }
        await api.forgetMachine(target.machineKey);
        invalidateAccountMachines();
        await load();
      }
      setPendingAccountForget(null);
      showToast({ tone: "success", title: accountMachineForgottenToast(accountMachineDisplayName(target)) });
    } catch (err) {
      setRemoveError(ipcErrorMessage(err) || "Couldn't forget that computer.");
    } finally {
      setRemoving(false);
    }
  }, [load, pendingAccountForget, workspace]);

  // "Sign out and remove…" on this computer: the account removal, then a
  // local sign-out. The account status flips to signed out on its own.
  const confirmThisRemoval = useCallback(async () => {
    const api = accountBridge();
    if (!api?.removeThisComputer) {
      setPendingThisRemoval(false);
      return;
    }
    setRemoving(true);
    setRemoveError(null);
    try {
      await api.removeThisComputer();
      setPendingThisRemoval(false);
      invalidateAccountMachines();
      void load();
    } catch (err) {
      setRemoveError(ipcErrorMessage(err) || "Couldn't sign this computer out.");
    } finally {
      setRemoving(false);
    }
  }, [load]);

  const forgottenMachines: AdeAccountForgottenMachine[] = usingWorkspaceRoster
    ? workspace?.forgottenMachines ?? []
    : result?.state === "ok" ? result.forgotten ?? [] : [];

  const showForgottenAgain = useCallback(async (forgotten: AdeAccountForgottenMachine) => {
    setShowingAgainKey(forgotten.machineKey);
    setRemoveError(null);
    try {
      if (workspace) {
        if (!workspace.showForgottenMachine) return;
        await workspace.showForgottenMachine(forgotten.machineKey);
      } else {
        const api = accountBridge();
        if (!api?.unforgetMachine) return;
        await api.unforgetMachine(forgotten.machineKey);
        invalidateAccountMachines();
        await load();
      }
      showToast({ tone: "success", title: accountMachineShownAgainToast(forgotten.name) });
    } catch (err) {
      setRemoveError(ipcErrorMessage(err) || "Couldn't show that computer again.");
    } finally {
      setShowingAgainKey(null);
    }
  }, [load, workspace]);

  const confirmForget = useCallback(async () => {
    const target = pendingForget;
    if (!target || !workspace) {
      setPendingForget(null);
      return;
    }
    setRemoving(true);
    setRemoveError(null);
    try {
      if (target.environmentEnvId) {
        await workspace.forgetEnvironment(target.environmentEnvId);
      }
      workspace.forgetMachineCatalog(target.catalogKeys);
      setPendingForget(null);
    } catch (err) {
      setRemoveError(ipcErrorMessage(err) || "Couldn't forget that computer on this browser.");
    } finally {
      setRemoving(false);
    }
  }, [pendingForget, workspace]);

  /**
   * This computer's row line, the one home of its facts: "DAEX 1.4.2 · Reachable over your local network
   * and Tailscale". Its name, presence and route pills sit on the row; "not on your account" is the banner.
   */
  const reachLine = (row: ComputerDisplayRow): string | null => {
    if (!row.thisMac) return null;
    const names = row.accountMachine
      ? routes.routeItemsFor(row)
        .filter((item) => item.tone === "on")
        .map((item) => (item.kind === "lan" ? "your local network" : item.label))
      : [];
    const list = names.length === 0 ? null : names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
    return [thisComputerVersion?.text ?? null, list ? `Reachable over ${list}` : null].filter(Boolean).join(" · ") || null;
  };


  const directoryOffline =
    (!usingWorkspaceRoster && (result?.state === "unavailable" || result?.state === "not_configured"))
    || (usingWorkspaceRoster && (workspace.account.state === "directory_unavailable" || workspace.account.state === "unconfigured"));

  return (
    <>
    <ModernSection
      group="Computers"
      anchor={YOUR_COMPUTERS_SETTINGS_ANCHOR}
      title="Your computers"
      icon={<Desktop size={15} weight="bold" />}
      tone="blue"
      hint={(
        <>
          Every computer signed in to this account. Open one to see how it connects and what's signed in on it. {summary}
        </>
      )}
      actions={!webMode ? (
        <button type="button" className="ade-acct-btn" onClick={() => openConnectionsPanel("machines")}>
          Manage connections
          <ArrowRight size={12} weight="bold" />
        </button>
      ) : null}
    >
      <div className="ade-acct-banners">
      {/*
        A missing directory row used to be treated as a one-way removal. Restart,
        sign-out, and reinstall still cannot put a truly revoked machine back,
        which is why Reconnect lives here — but the same empty row also appears
        when this computer simply stopped publishing. The copy must not claim
        removal as fact.

        A refusal shows it too, even when the list still has a row for this
        computer: the shell banner hides on this page and points here, so a
        stale row must not hide the only Reconnect button.
      */}
      {showReconnectRow ? (
        <Banner
          layout="inline"
          model={{
            id: "this-computer-reconnect",
            tone: "warning",
            title: missingCopy.title,
            detail: signInLinkUrl ? (
              <>
                {reconnectAction.detail}
                <SignInLinkFallback url={signInLinkUrl} />
              </>
            ) : reconnectAction.detail,
            busy: reconnectAction.busy,
            actions: [{
              label: reconnectAction.label,
              onClick: reconnectAction.onClick,
              disabled: reconnectAction.disabled || repair.pending,
              variant: reconnectAction.cancels ? "secondary" : "solid",
            }],
            extra: repair.available ? (
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                <BrainRepairButton repair={repair} height={30} disabled={reconnecting} />
              </div>
            ) : undefined,
          }}
        />
      ) : null}

      {rows.length > MOBILE_LIVE_MACHINE_LIMIT ? (
        <Banner
          layout="inline"
          model={{
            id: "mobile-live-machine-limit",
            tone: "info",
            icon: <DeviceMobile size={16} weight="duotone" />,
            title: `The ${BRAND.NAME} phone app keeps ${MOBILE_LIVE_MACHINE_LIMIT} computers live at a time`,
            detail: "The others show their last update and connect when you open them on your phone.",
          }}
        />
      ) : null}

      {renameError ? (
        <Banner
          layout="inline"
          model={{ id: "this-computer-rename-error", tone: "error", title: renameError }}
        />
      ) : null}

      {/*
        The directory refused the re-pair without proof of a fresh sign-in, so
        the "Confirm it's you" step is in flight. The browser is already open on the pre-filled page;
        the code is shown for the case where it opened without it. The warning
        row above says the same words and holds the Cancel when it is shown;
        this row carries them when the attempt came from the ⋮ menu instead.
      */}
      {reconnectAction.cancels && !showReconnectRow ? (
        <Banner
          layout="inline"
          model={{
            id: "this-computer-reconnect-running",
            tone: "info",
            title: reconnectAction.detail,
            detail: signInLinkUrl ? <SignInLinkFallback url={signInLinkUrl} /> : undefined,
            busy: true,
            actions: [{ label: reconnectAction.label, onClick: reconnectAction.onClick, variant: "secondary" }],
          }}
        />
      ) : null}

      {/*
        Rendered independently of the warning row: a successful reconnect
        refreshes the directory and the row disappears with it, and the
        confirmation must outlive the state that prompted it. While the row is
        shown it already carries a failure's reason in place of its body.
      */}
      {reconnectOutcome && (!showReconnectRow || reconnectOutcome.tone === "success") ? (
        <Banner
          layout="inline"
          model={{
            id: "this-computer-reconnect-outcome",
            tone: reconnectOutcome.tone === "danger" ? "error" : reconnectOutcome.tone,
            title: reconnectOutcome.message,
            extra: reconnectOutcome.offerRepair && repair.available ? (
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                <BrainRepairButton repair={repair} height={30} />
              </div>
            ) : undefined,
          }}
        />
      ) : null}

      {removeError ? (
        <Banner
          layout="inline"
          model={{ id: "this-computer-remove-error", tone: "error", title: removeError }}
        />
      ) : null}
      </div>

      {rows.length > 0 || directoryOffline || adeCloudShown || wipes.length > 0 || forgottenMachines.length > 0 ? (
        <ModernRows>
          {rows.map((row) => {
            const machine = row.accountMachine;
            const menuOpen = openMenuKey === row.key;
            const renaming = Boolean(machine && renamingKey === machine.machineKey);
            const inventoryState = machine ? inventoryByMachine[machine.machineKey] : undefined;
            const expanded = Boolean(machine && expandedMachineKey === machine.machineKey);
            const routesPanel = expanded ? routes.routesPanelFor(row) : null;
            return (
              <div key={row.key} className="ade-acct-machine">
                <div className="ade-acct-machine-row">
                  {machine ? (
                    <button
                      type="button"
                      className="ade-acct-caret"
                      aria-label={`${expanded ? "Hide" : "Show"} details for ${row.name}`}
                      aria-expanded={expanded}
                      onClick={() => void toggleMachineInventory(row)}
                    >
                      <CaretRight size={12} weight="bold" />
                    </button>
                  ) : <span className="ade-acct-caret-spacer" />}
                  <span className="ade-acct-glyph" aria-hidden>
                    <MachineAvatar
                      colorKey={row.key}
                      name={row.name}
                      platform={machinePlatform(machine?.platform)}
                      formFactor={machineFormFactor({ name: row.name, power: machine?.power })}
                      size={32}
                      dimmed={!row.awake}
                    />
                    {/* The dot states the SAME presence as the line beside it. */}
                    <span
                      className="ade-acct-presence"
                      data-machine-presence={row.presence ?? undefined}
                      style={{
                        background: row.statusColor,
                        boxShadow: row.awake
                          ? `0 0 0 2px var(--color-bg), 0 0 0 4px color-mix(in srgb, ${row.statusColor} 25%, transparent)`
                          : undefined,
                      }}
                    />
                  </span>
                  <div className="ade-acct-machine-body" data-machine-presence={row.presence ?? undefined}>
                    {renaming && machine ? (
                      <form
                        className="ade-acct-rename"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void saveRename(machine);
                        }}
                      >
                        <input
                          aria-label={`Name for ${row.name}`}
                          autoFocus
                          maxLength={80}
                          value={renameValue}
                          disabled={renameBusy}
                          onChange={(event) => setRenameValue(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") {
                              event.preventDefault();
                              cancelRename();
                            }
                          }}
                        />
                        <button type="submit" className="ade-acct-btn" data-tone="primary" disabled={renameBusy || !renameValue.trim()}>
                          {renameBusy ? "Saving…" : "Save"}
                        </button>
                        {machine.customName ? (
                          <button type="button" className="ade-acct-btn" disabled={renameBusy} onClick={() => void saveRename(machine, null)}>
                            Use hostname
                          </button>
                        ) : null}
                        <button type="button" className="ade-acct-btn" data-variant="ghost" disabled={renameBusy} onClick={cancelRename}>
                          Cancel
                        </button>
                      </form>
                    ) : (
                      <>
                        <div className="ade-acct-machine-title">
                          <span
                            className="ade-acct-machine-name"
                            data-machine-presence={row.presence ?? undefined}
                            title={row.adeHome ?? undefined}
                          >
                            {row.label}
                          </span>
                          {row.thisMac ? <span className="kit-tag">{THIS_MACHINE_NAME}</span> : null}
                          {row.rememberedOnly ? <span className="kit-tag">This browser</span> : null}
                          {row.connected ? <span className="kit-tag" data-tone="ok">Connected</span> : null}
                        </div>
                        {row.statusLine ?? reachLine(row) ? (
                          <div className="ade-acct-machine-status" data-awake={row.awake ? "true" : undefined}>
                            {row.statusLine ?? reachLine(row)}
                          </div>
                        ) : null}
                        {/* No inventory chips here. A collapsed machine row is
                            "which computer, is it up" — a second line of
                            "Claude · 2 accounts · 6 models" chips made every
                            row two lines tall to say something nobody reads at
                            a glance. It is all in the expanded details now,
                            grouped and with the provider marks on it. */}
                      </>
                    )}
                  </div>
                  {!renaming && machine ? (
                    <RoutePills items={routes.routeItemsFor(row)} dimmed={!row.awake} />
                  ) : null}
                  {renaming ? (
                    <span style={{ width: 28, flexShrink: 0 }} />
                  ) : (
                    <button
                      type="button"
                      className="ade-acct-btn ade-acct-icon-btn ade-acct-kebab"
                      data-variant="ghost"
                      aria-label={`Options for ${row.name}`}
                      aria-haspopup="menu"
                      aria-expanded={menuOpen}
                      onClick={(event) =>
                        menuOpen ? closeMenu() : openMenu(row.key, event.currentTarget)
                      }
                    >
                      <DotsThreeVertical size={16} weight="bold" />
                    </button>
                  )}
                </div>
                {expanded && machine ? (
                  <div data-machine-inventory-detail className="ade-acct-inventory">
                    {routesPanel ? (
                      <>
                        <InventoryGroupLabel>Connection</InventoryGroupLabel>
                        {routesPanel}
                      </>
                    ) : null}
                    {inventoryState?.status === "loading" ? (
                      <div role="status" className="ade-acct-inventory-empty">
                        Loading provider inventory…
                      </div>
                    ) : inventoryState?.status === "error" && inventoryState.needsUpdate ? (
                      // One ask per computer: the routes panel above may already make it.
                      routes.asksForUpdate(row) ? null : (
                        <MachineNeedsUpdate
                          machineKey={machine.machineKey}
                          machineName={row.name}
                          unlocks="to see what it has installed here."
                        />
                      )
                    ) : inventoryState?.status === "error" ? (
                      <div role="status" className="ade-acct-inventory-empty">
                        {inventoryState.message}
                      </div>
                    ) : inventoryState?.status === "ready" ? (
                      <>
                        <InventoryGroupLabel>Signed in here</InventoryGroupLabel>
                        <SignedInList detail={inventoryState.detail} />
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}

          <MachineWipeRows wipes={wipes} />

          {adeCloudShown ? (
            // One row for all of ADE Cloud: its computers, plan and hours live in ADE Cloud settings.
            <div className="ade-acct-machine">
              <div className="ade-acct-machine-row">
                <span className="ade-acct-caret-spacer" />
                <span className="ade-acct-glyph" aria-hidden>
                  <MachineAvatar
                    colorKey={ADE_CLOUD_MACHINE_ID}
                    name={ADE_CLOUD_NAME}
                    platform={machinePlatform(null, "linux")}
                    formFactor={machineFormFactor({ name: ADE_CLOUD_NAME })}
                    size={32}
                  />
                </span>
                <div className="ade-acct-machine-body">
                  <div className="ade-acct-machine-title">
                    <span className="ade-acct-machine-name">{ADE_CLOUD_NAME}</span>
                  </div>
                  <div className="ade-acct-machine-status">Its computers start when a lane needs one. Manage it in {BRAND.CLOUD_NAME} settings.</div>
                </div>
              </div>
            </div>
          ) : null}

          {forgottenMachines.length > 0 ? (
            // Hidden with "Forget": still signed in, off the list everywhere.
            <div className="ade-acct-forgotten" data-forgotten-machines>
              <button
                type="button"
                className="ade-acct-caret-row"
                aria-expanded={forgottenOpen}
                onClick={() => setForgottenOpen((open) => !open)}
              >
                <CaretRight
                  size={12}
                  weight="bold"
                  style={{ transform: forgottenOpen ? "rotate(90deg)" : undefined, transition: "transform 120ms" }}
                />
                {forgottenAccountMachinesHeading(forgottenMachines.length)}
              </button>
              {forgottenOpen ? (
                <ul className="ade-acct-forgotten-list">
                  {forgottenMachines.map((forgotten) => (
                    <li key={forgotten.machineKey} className="ade-acct-forgotten-row">
                      <span className="ade-acct-forgotten-name">{forgotten.name ?? "Unnamed computer"}</span>
                      <button
                        type="button"
                        className="ade-acct-btn"
                        disabled={showingAgainKey != null}
                        onClick={() => void showForgottenAgain(forgotten)}
                      >
                        {showingAgainKey === forgotten.machineKey ? "Showing…" : ACCOUNT_MACHINE_SHOW_AGAIN_LABEL}
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {directoryOffline ? (
            <div className="ade-acct-footnote" style={rows.length === 0 && !adeCloudShown ? { borderTop: 0 } : undefined}>
              <span>
                {webMode
                  ? "Use the machine menu above to switch computers."
                  : result?.state === "not_configured" || workspace?.account.state === "unconfigured"
                  ? "Your computers still connect from Connections — the shared directory just isn't live yet."
                  : "Your computers still connect from Connections while the directory reconnects."}
              </span>
              {result?.state === "unavailable" || workspace?.account.state === "directory_unavailable" ? (
                <button
                  type="button"
                  className="ade-acct-btn"
                  onClick={() => {
                    if (workspace) void workspace.retryDirectory();
                    else void load();
                  }}
                >
                  Retry
                </button>
              ) : null}
            </div>
          ) : null}
        </ModernRows>
      ) : null}

      {openMenuKey && openMenuRow && menuAnchor
        ? createPortal(
            <ViewportOverlayHost layer="contextMenu">
              <>
                <div
                  aria-hidden="true"
                  onClick={closeMenu}
                  style={{ position: "absolute", inset: 0, pointerEvents: "auto" }}
                />
                <div
                  ref={menuRef}
                  role="menu"
                  className="ade-acct-menu"
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    event.preventDefault();
                    event.stopPropagation();
                    closeMenu();
                  }}
                  style={{
                    left: menuPosition?.left ?? menuAnchor.x,
                    top: menuPosition?.top ?? menuAnchor.y,
                    visibility: menuPosition ? "visible" : "hidden",
                    width: ACCOUNT_MENU_WIDTH,
                  }}
                >
                {openMenuMachine ? (
                <button
                  ref={menuItemRef}
                  type="button"
                  role="menuitem"
                  className="ade-acct-menu-item"
                  onClick={() => {
                    const machine = openMenuMachine;
                    closeMenu();
                    startRename(machine);
                  }}
                >
                  Rename…
                </button>
                ) : null}
                {/*
                  Always offered for the local row, not only when the banner
                  fires. Detection needs the directory to answer `ok`, so a
                  machine whose directory read is failing — or whose account has
                  no rows at all — would otherwise have no way back at all.
                */}
                {openMenuMachine && isThisMac(openMenuMachine) && canReconnect ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="ade-acct-menu-item"
                    disabled={reconnectAction.disabled}
                    onClick={() => {
                      closeMenu();
                      reconnectAction.onClick();
                    }}
                  >
                    {reconnectAction.label}
                  </button>
                ) : null}
                {/*
                  Another machine: "Remove from account…" signs it out and takes
                  it off the list everywhere; "Forget…" only hides it (it stays
                  signed in). This computer gets its own, explicit
                  "Sign out and remove…", never the same label pointed at itself.
                */}
                {openMenuMachine && !isThisMac(openMenuMachine) ? (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className="ade-acct-menu-item"
                      data-tone="danger"
                      onClick={() => {
                        const machine = openMenuMachine;
                        closeMenu();
                        setRemoveError(null);
                        setPendingRemoval(machine);
                      }}
                    >
                      {ACCOUNT_MACHINE_MENU_LABELS.remove}
                    </button>
                    {(workspace ? workspace.forgetAccountMachine : accountBridge()?.forgetMachine) ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="ade-acct-menu-item"
                        onClick={() => {
                          const machine = openMenuMachine;
                          closeMenu();
                          setRemoveError(null);
                          setPendingAccountForget(machine);
                        }}
                      >
                        {ACCOUNT_MACHINE_MENU_LABELS.forget}
                      </button>
                    ) : null}
                  </>
                ) : null}
                {openMenuMachine && isThisMac(openMenuMachine) && !webMode && accountBridge()?.removeThisComputer ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="ade-acct-menu-item"
                    data-tone="danger"
                    onClick={() => {
                      closeMenu();
                      setRemoveError(null);
                      setPendingThisRemoval(true);
                    }}
                  >
                    {ACCOUNT_MACHINE_MENU_LABELS.removeThisComputer}
                  </button>
                ) : null}
                {/* Same rule as removal: never the local row, which has its own sign-out. */}
                {openMenuMachine && !isThisMac(openMenuMachine) && canWipe ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="ade-acct-menu-item"
                    data-tone="danger"
                    onClick={() => {
                      const machine = openMenuMachine;
                      closeMenu();
                      setRemoveError(null);
                      setPendingWipe(machine);
                    }}
                  >
                    Sign out and wipe…
                  </button>
                ) : null}
                {/* Only a computer this browser remembers with no account row: an account row has Forget above. */}
                {openMenuRow.rememberedOnly || (openMenuRow.environmentEnvId && !openMenuMachine) ? (
                  <button
                    ref={openMenuMachine ? undefined : menuItemRef}
                    type="button"
                    role="menuitem"
                    className="ade-acct-menu-item"
                    data-tone="danger"
                    onClick={() => {
                      const row = openMenuRow;
                      closeMenu();
                      setRemoveError(null);
                      setPendingForget(row);
                    }}
                  >
                    Forget on this browser…
                  </button>
                ) : null}
                </div>
              </>
            </ViewportOverlayHost>,
            document.body,
          )
        : null}

      {/*
        Removal is only reachable from a row's options menu, and that menu is
        withheld for the local machine — so this sheet always names some OTHER
        machine. It must never borrow THIS_MACHINE_NAME, and it can't assume the
        machine on the far end runs macOS.
      */}
      {pendingRemoval ? (
        <ConfirmSheet
          title={accountMachineRemoveConfirmTitle(accountMachineRowLabel(pendingRemoval))}
          body={[
            accountMachineRemovalConfirmBody(pendingRemoval),
            pendingRemovalScoutWarning,
          ].filter(Boolean).join("\n\n")}
          confirmLabel={ACCOUNT_MACHINE_REMOVE_CONFIRM_LABEL}
          danger
          busy={removing}
          onConfirm={() => void confirmRemoval()}
          onCancel={() => {
            setPendingRemoval(null);
            setRemoving(false);
          }}
        />
      ) : null}
      {pendingWipe ? (
        <ConfirmSheet
          title={`Sign out and wipe ${accountMachineRowLabel(pendingWipe) ?? "Unnamed computer"}?`}
          body={machineWipeConfirmBody(accountMachineRowLabel(pendingWipe) ?? "This computer")}
          confirmLabel="Sign out and wipe"
          danger
          busy={removing}
          onConfirm={() => void confirmWipe()}
          onCancel={() => {
            setPendingWipe(null);
            setRemoving(false);
          }}
        />
      ) : null}
      {pendingAccountForget ? (
        <ConfirmSheet
          title={accountMachineForgetConfirmTitle(accountMachineRowLabel(pendingAccountForget))}
          body={accountMachineForgetConfirmBody(accountMachineDisplayName(pendingAccountForget))}
          confirmLabel={ACCOUNT_MACHINE_FORGET_CONFIRM_LABEL}
          busy={removing}
          onConfirm={() => void confirmAccountForget()}
          onCancel={() => {
            setPendingAccountForget(null);
            setRemoving(false);
          }}
        />
      ) : null}
      {pendingThisRemoval ? (
        <ConfirmSheet
          title={THIS_COMPUTER_REMOVE_CONFIRM.title}
          body={THIS_COMPUTER_REMOVE_CONFIRM.body}
          confirmLabel={THIS_COMPUTER_REMOVE_CONFIRM.confirmLabel}
          danger
          busy={removing}
          onConfirm={() => void confirmThisRemoval()}
          onCancel={() => {
            setPendingThisRemoval(false);
            setRemoving(false);
          }}
        />
      ) : null}
      {routes.relayDialog}
      {pendingForget ? (
        <ConfirmSheet
          title={`Remove ${pendingForget.name}?`}
          body={`Removes ${pendingForget.name} from your list of computers in this browser — nothing on that computer is deleted.`}
          confirmLabel="Remove"
          danger
          busy={removing}
          onConfirm={() => void confirmForget()}
          onCancel={() => {
            setPendingForget(null);
            setRemoving(false);
          }}
        />
      ) : null}
    </ModernSection>
    {between}
    {routes.privateNetwork}
    </>
  );
}
