import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ArrowSquareOut,
  DesktopTower,
  DeviceMobile,
  Globe,
  UserCircle,
  X,
} from "@phosphor-icons/react";
import type { CSSProperties } from "react";
import type {
  AdeAccountMachine,
  AdeAccountMachinesResult,
  MachineConnectionRoutes,
  GitHubStatus,
  RemoteRuntimeConnectionSnapshot,
  RemoteRuntimeTarget,
} from "../../../shared/types";
import { RemoteTargetList } from "../remoteTargets/RemoteTargetList";
import type { MachineSection } from "../remoteTargets/remoteMachineModel";
import { ThisComputerStatus } from "../remoteTargets/ThisComputerStatus";
import { useThisComputerOffline } from "../../lib/thisComputerOffline";
import { HostReachabilityCheck } from "../remoteTargets/HostReachabilityCheck";
import {
  PhoneConnectionsTab,
  ThisComputerPairingCode,
  ThisMacCard,
  canShowPairingCode,
  WebConnectionsTab,
  useSyncConnections,
  type RevokeConfirm,
} from "../settings/SyncDevicesSection";
import { confirmDialog } from "../ui/dialog";
import {
  accountAvatarImage,
  accountInitials,
  accountSessionConnectionsAction,
  accountSessionConnectionsActionAria,
  accountSessionConnectionsSubtitle,
  accountSessionState,
  accountSessionTitle,
  fetchAccountMachines,
  invalidateAccountMachines,
  providerTint,
  useAccountStatus,
} from "../../lib/account";
import type { ConnectionsPanelTab } from "../../lib/connectionsPanel";
import { flashRowHighlight } from "../../lib/flashRowHighlight";
import { RoutePills } from "../account/MachineRoutes";
import { machineReachHeadline, machineRouteItems } from "../account/machineRouteModel";
import { routesAvailable } from "../account/useMachineRoutes";
import { rgbCss, useProfilePalette } from "../account/useProfilePalette";
import { useActiveRepositoryReader } from "../../state/repositoryScope";
import { useOptionalWebWorkspace } from "../../webclient/workspace/WebWorkspaceContext";
import "../remoteTargets/connections.css";
import { COLORS, SANS_FONT } from "../lanes/laneDesignTokens";
import { BRAND } from "../../../shared/brand";
import { settingsRouteFor } from "../settings/settingsManifest";

type ConnectionsPanelProps = {
  /**
   * "web": ADE Web. It has no This computer, no pairing code and no phone or
   * browser devices of its own, so only the account header and the machines
   * list show, and nothing polls the local sync status.
   */
  variant?: "desktop" | "web";
  initialTab?: ConnectionsPanelTab;
  machineId?: string | null;
  onClose: () => void;
  onDisconnectRequested?: (target: RemoteRuntimeTarget) => boolean | Promise<boolean>;
  onRemoveRequested?: (target: RemoteRuntimeTarget) => boolean | Promise<boolean>;
};

const TABS: Array<{ key: ConnectionsPanelTab; label: string; icon: typeof DesktopTower }> = [
  { key: "machines", label: "Machines", icon: DesktopTower },
  { key: "mobile", label: "Phone", icon: DeviceMobile },
  { key: "web", label: "Web", icon: Globe },
];

/** The header: who is signed in, on a strip painted from their profile picture. */
function AccountHeader({
  githubStatus,
  onNavigate,
  onClose,
}: {
  githubStatus?: GitHubStatus | null;
  onNavigate: () => void;
  onClose: () => void;
}) {
  const { status } = useAccountStatus();
  const githubConnected = Boolean(githubStatus?.connected);
  const avatarImage = accountAvatarImage(status, githubStatus?.userLogin ?? null);
  const ringTint = providerTint(status, githubConnected);
  const [imgBroken, setImgBroken] = useState(false);
  const palette = useProfilePalette(imgBroken ? null : avatarImage, ringTint);
  const [base, deep, , bright, light] = palette.ramp;

  // State-first title so the panel reads honestly at a glance. A session that
  // could not be READ is not a sign-out, and must not be summarized as one.
  const sessionState = accountSessionState(status);
  const active = sessionState === "active";
  const title = active ? status.name || status.email || accountSessionTitle(sessionState) : accountSessionTitle(sessionState);
  const subtitle = active
    ? status.name && status.email ? status.email : accountSessionConnectionsSubtitle(sessionState)
    : accountSessionConnectionsSubtitle(sessionState);

  return (
    <div
      className="ade-cx-head"
      style={{
        "--cx-base": rgbCss(base!),
        "--cx-deep": rgbCss(deep!),
        "--cx-bright": rgbCss(bright!, 0.85),
        "--cx-light": rgbCss(light!, 0.55),
      } as CSSProperties}
    >
      {/* Close is rendered first so it remains the panel's leading focus stop,
          then ordered to the right for layout. */}
      <button
        type="button"
        className="ade-cx-head-btn ade-cx-head-close"
        onClick={onClose}
        title="Close connections"
        aria-label="Close connections"
        style={{ order: 3 }}
      >
        <X size={13} weight="bold" />
      </button>
      <button
        type="button"
        onClick={onNavigate}
        className="ade-cx-head-who"
        style={{ order: 1 }}
        aria-label={accountSessionConnectionsActionAria(sessionState)}
      >
        {avatarImage && !imgBroken ? (
          <img
            src={avatarImage}
            alt=""
            width={36}
            height={36}
            draggable={false}
            onError={() => setImgBroken(true)}
            className="ade-cx-head-avatar"
          />
        ) : status.signedIn ? (
          <span className="ade-cx-head-avatar ade-cx-head-monogram">{accountInitials(status)}</span>
        ) : (
          <UserCircle size={36} weight="regular" />
        )}
        <span style={{ minWidth: 0, flex: 1 }}>
          <span className="ade-cx-head-name">{title}</span>
          {subtitle ? <span className="ade-cx-head-email">{subtitle}</span> : null}
        </span>
      </button>
      {/* In a narrow panel the signed-in button keeps only its icon. */}
      <button
        type="button"
        onClick={onNavigate}
        className="ade-cx-head-btn"
        style={{ order: 2 }}
        {...(active ? { "aria-label": "Account", "data-icon-only-narrow": "" } : {})}
      >
        {active ? <UserCircle size={13} weight="bold" /> : null}
        {active
          ? <span className="ade-cx-head-btn-label">Account</span>
          : accountSessionConnectionsAction(sessionState)}
      </button>
    </div>
  );
}

/**
 * This computer's routes as the Account page's badges: which ways other
 * devices can reach it. Only for this computer itself; a window bound to
 * another machine shows that machine in the card, and these would describe
 * the wrong one.
 */
function ThisComputerRouteBadges({ accountMachines }: { accountMachines: AdeAccountMachine[] | undefined }) {
  const [routes, setRoutes] = useState<MachineConnectionRoutes | null>(null);
  const [localKey, setLocalKey] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void window.ade?.account?.getConnectionRoutes?.({ machineKey: null })
      .then((next) => {
        if (!cancelled) setRoutes(next);
      })
      .catch(() => {});
    void window.ade?.account?.getLocalMachineIdentity?.()
      .then((identity) => {
        if (!cancelled) setLocalKey(identity.machineKey);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  const machine = accountMachines?.find((entry) => entry.machineKey === localKey) ?? null;
  const items = useMemo(() => machineRouteItems(machine, routes), [machine, routes]);
  if (!routes && !machine) return <span className="ade-cx-reach-label">Can other devices reach this computer?</span>;
  return (
    <span className="ade-cx-reach">
      <RoutePills items={items} />
      <span className="ade-cx-reach-label">{machineReachHeadline(items)}</span>
    </span>
  );
}

const confirmRevoke: RevokeConfirm = ({ name, connected }) =>
  confirmDialog({
    title: "Revoke access?",
    message: connected
      ? `${name} will be disconnected and lose access to this computer until it connects again.`
      : `${name} will lose access to this computer until it connects again.`,
    confirmLabel: "Revoke",
    destructive: true,
  });

export function ConnectionsPanel(props: ConnectionsPanelProps) {
  return props.variant === "web" ? <HostedConnectionsPanel {...props} /> : <DesktopConnectionsPanel {...props} />;
}

/** Longer than the shared cache's 15 s, so each tick is a real directory read. */
const ACCOUNT_MACHINES_REFRESH_MS = 20_000;

/**
 * The account machines, read when the panel opens, every 20 s while it is open, and on request.
 *
 * `known` is a list this window already holds (ADE Web's account, which the
 * home page lists from): the panel opens on it and follows it, so it never
 * says "no computers" while its own read is on the way.
 */
function usePanelAccountMachines(enabled: boolean, known: AdeAccountMachinesResult | null = null) {
  const [accountMachines, setAccountMachines] = useState<AdeAccountMachinesResult | null>(known);
  const knownRef = useRef(known);
  knownRef.current = known;
  useEffect(() => {
    if (known) setAccountMachines(known);
  }, [known]);
  const loadAccountMachines = useCallback(async (options?: { force?: boolean }) => {
    // Shared cache: the popover unmounts on close, so a per-open fetch would
    // start cold every time and one slow call would render an empty list.
    const result = await fetchAccountMachines(options);
    // A read that failed says nothing about the account; the list this window
    // holds stays. Signed out is the one answer that replaces it.
    const kept = result.state !== "ok" && result.state !== "signed_out" ? knownRef.current : null;
    setAccountMachines(kept ?? result);
  }, []);
  const reloadAccountMachines = useCallback(() => {
    invalidateAccountMachines();
    void loadAccountMachines({ force: true });
  }, [loadAccountMachines]);
  // Fetch account machines whenever the Machines tab opens (including the first
  // render) without blocking the local saved/discovered rows.
  useEffect(() => {
    if (!enabled) return;
    void loadAccountMachines();
    // While the panel is open the rows follow the account directory: a
    // computer that went offline (or came back) changes its words within one
    // read, not when the panel next opens.
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void loadAccountMachines();
    }, ACCOUNT_MACHINES_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [enabled, loadAccountMachines]);
  return { accountMachines, reloadAccountMachines };
}

/** GitHub status from the reader copy of the open repository; none offline. */
function usePanelGitHubStatus(): GitHubStatus | null {
  const [githubStatus, setGithubStatus] = useState<GitHubStatus | null>(null);
  const githubReaderPin = useActiveRepositoryReader();
  useEffect(() => {
    let cancelled = false;
    if (!githubReaderPin) {
      setGithubStatus(null);
      return undefined;
    }
    void window.ade.github
      ?.getStatus?.(undefined, githubReaderPin)
      .then((next) => {
        if (!cancelled) setGithubStatus(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [githubReaderPin?.key]);
  return githubStatus;
}

/** Flash the account machine row a caller asked for, once it renders. */
function useFocusAccountMachineRow(machineId: string | null, ready: boolean): void {
  const focusedMachineRequestRef = useRef<{ machineId: string; focused: boolean } | null>(null);
  useEffect(() => {
    if (focusedMachineRequestRef.current?.machineId !== machineId) {
      focusedMachineRequestRef.current = machineId ? { machineId, focused: false } : null;
    }
    const request = focusedMachineRequestRef.current;
    if (!ready || !machineId) return;
    if (!request || request.focused) return;
    const row = document.querySelector<HTMLElement>(`[data-account-machine-key="${CSS.escape(machineId)}"]`);
    if (!row) return;
    request.focused = true;
    return flashRowHighlight(row);
  }, [machineId, ready]);
}

function usePanelNavigation(onClose: () => void) {
  const navigate = useNavigate();
  const location = useLocation();
  const goToAccount = useCallback(() => {
    onClose();
    navigate("/account", {
      state: { returnTo: `${location.pathname}${location.search}${location.hash}` },
    });
  }, [location.hash, location.pathname, location.search, navigate, onClose]);
  const goToCloudSettings = useCallback(() => {
    onClose();
    navigate(settingsRouteFor("integrations.ade-cloud"));
  }, [navigate, onClose]);
  return { goToAccount, goToCloudSettings };
}

const PANEL_FRAME_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  maxHeight: "calc(100vh / var(--ade-web-zoom-factor, 1) - 96px)",
  borderRadius: "inherit",
  overflow: "hidden",
};

/**
 * ADE Web holds a fixed number of machine connections per tab and parks the
 * least recently used one to open another. The limit while the tab holds that
 * many, so the panel can say why a machine went back to "ready to connect";
 * null otherwise. The session manager loads on demand, so the desktop bundle
 * never takes in the web sync client.
 */
function useWebSessionLimitReached(): number | null {
  const [reachedLimit, setReachedLimit] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    void import("../../webclient/workspace/WebMachineSessionManager").then(({ WEB_MACHINE_SESSION_LIMIT }) => {
      if (cancelled) return;
      const remoteRuntime = window.ade.remoteRuntime;
      const apply = (snapshot: RemoteRuntimeConnectionSnapshot | null) => {
        if (cancelled || !snapshot) return;
        const held = snapshot.connections.filter(
          (connection) => connection.state === "connected" || connection.state === "connecting",
        ).length;
        setReachedLimit(held >= WEB_MACHINE_SESSION_LIMIT ? WEB_MACHINE_SESSION_LIMIT : null);
      };
      void remoteRuntime.getConnectionSnapshot?.().then(apply).catch(() => {});
      unsubscribe = remoteRuntime.onConnectionSnapshotChanged?.(apply);
    }).catch(() => {});
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, []);
  return reachedLimit;
}

/**
 * The landing site. `?home` asks for the website itself, should its "/" send a
 * signed-in visitor straight back here (see apps/web/index.html).
 */
const ADE_WEBSITE_URL = "https://daex.dev/?home";

function HostedConnectionsPanel({
  machineId = null,
  onClose,
  onDisconnectRequested,
  onRemoveRequested,
}: ConnectionsPanelProps) {
  const { status: accountStatus } = useAccountStatus();
  const githubStatus = usePanelGitHubStatus();
  // The account list this tab already read (the home page lists from it, and
  // every directory read updates it): the panel opens on it instead of empty.
  const workspaceAccount = useOptionalWebWorkspace()?.account ?? null;
  const workspaceMachines = workspaceAccount?.state === "signed_in" ? workspaceAccount.machines : null;
  const knownMachines = useMemo<AdeAccountMachinesResult | null>(
    () => (workspaceMachines ? { state: "ok", machines: workspaceMachines, message: null } : null),
    [workspaceMachines],
  );
  const { accountMachines, reloadAccountMachines } = usePanelAccountMachines(true, knownMachines);
  useFocusAccountMachineRow(machineId, accountMachines != null);
  const { goToAccount, goToCloudSettings } = usePanelNavigation(onClose);
  const sessionLimit = useWebSessionLimitReached();
  return (
    <div className="ade-cx-panel" style={PANEL_FRAME_STYLE}>
      <AccountHeader githubStatus={githubStatus} onNavigate={goToAccount} onClose={onClose} />
      <div style={{ overflowY: "auto", padding: 12 }} data-onboarding-anchor="connections-machines">
        {sessionLimit != null ? (
          <div style={{ color: COLORS.textMuted, fontFamily: SANS_FONT, fontSize: 12, lineHeight: 1.45, marginBottom: 10 }}>
            This tab keeps {sessionLimit} computers connected at once. Others stay listed and connect when you
            open them.
          </div>
        ) : null}
        <RemoteTargetList
          onDisconnectRequested={onDisconnectRequested}
          onRemoveRequested={onRemoveRequested}
          accountMachines={accountMachines?.machines}
          sessionLimit={sessionLimit}
          accountMachinesState={accountMachines?.state}
          accountSignedIn={accountStatus.signedIn}
          onAccountRequested={goToAccount}
          onAccountMachinesChanged={reloadAccountMachines}
          onOpenCloudSettings={goToCloudSettings}
          accountEmail={accountStatus.email ?? null}
          thisComputerCode={null}
          focusMachineKey={machineId}
        />
      </div>
      <div style={{ borderTop: `1px solid ${COLORS.border}`, padding: "8px 12px" }}>
        <a
          href={ADE_WEBSITE_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors hover:bg-white/[0.06]"
          style={{ color: COLORS.textMuted, fontFamily: SANS_FONT, fontSize: 12, textDecoration: "none" }}
        >
          {BRAND.NAME} website
          <ArrowSquareOut size={12} weight="regular" />
        </a>
      </div>
    </div>
  );
}

function DesktopConnectionsPanel({
  initialTab = "machines",
  machineId = null,
  onClose,
  onDisconnectRequested,
  onRemoveRequested,
}: ConnectionsPanelProps) {
  const { status: accountStatus } = useAccountStatus();
  const [tab, setTab] = useState<ConnectionsPanelTab>(initialTab);
  // Machines' Show/Hide per folded section: kept across tab switches, reset
  // with the panel (it unmounts when Connections closes).
  const [machineSectionOverrides, setMachineSectionOverrides] = useState<Partial<Record<MachineSection, boolean>>>({});
  const machineSectionOverridesProp = useMemo(
    () => ({ value: machineSectionOverrides, set: setMachineSectionOverrides }),
    [machineSectionOverrides],
  );
  const [connectionSnapshot, setConnectionSnapshot] =
    useState<RemoteRuntimeConnectionSnapshot | null>(null);
  const sync = useSyncConnections();
  // `sync.status` is always this physical computer's snapshot, so a
  // remote-bound tab still asks whether THIS computer is offline.
  const thisComputerOffline = useThisComputerOffline(sync.status?.routeHealth);
  // GitHub status comes from the reader copy of the open repository.
  // No copy online: no status, and the GitHub row shows "not connected".
  const githubStatus = usePanelGitHubStatus();
  const { accountMachines, reloadAccountMachines } = usePanelAccountMachines(tab === "machines");
  useFocusAccountMachineRow(machineId, tab === "machines" && accountMachines != null);
  const { goToAccount, goToCloudSettings } = usePanelNavigation(onClose);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  // Track remote-machine connections so the Machines tab can show a live dot.
  // The Phone/Web dots reuse the sync device list already fetched above.
  const applyConnectionSnapshot = useCallback((snapshot: RemoteRuntimeConnectionSnapshot) => {
    setConnectionSnapshot((current) =>
      !current || snapshot.updatedAt >= current.updatedAt ? snapshot : current,
    );
  }, []);

  useEffect(() => {
    let cancelled = false;
    const { getConnectionSnapshot, onConnectionSnapshotChanged } = window.ade.remoteRuntime;
    if (getConnectionSnapshot) {
      void getConnectionSnapshot()
        .then((snapshot) => {
          if (!cancelled && snapshot) applyConnectionSnapshot(snapshot);
        })
        .catch(() => {});
    }
    const unsubscribe = onConnectionSnapshotChanged?.((snapshot) => {
      if (!cancelled) applyConnectionSnapshot(snapshot);
    });
    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [applyConnectionSnapshot]);

  const activeTabs = useMemo<Record<ConnectionsPanelTab, boolean>>(() => {
    const machines = (connectionSnapshot?.connectedCount ?? 0) > 0;
    const mobile = sync.devices.some(
      (device) => !device.isLocal && device.deviceType === "phone" && device.connectionState === "connected",
    );
    const web = sync.devices.some(
      (device) => !device.isLocal && device.deviceType === "browser" && device.connectionState === "connected",
    );
    return { machines, mobile, web };
  }, [connectionSnapshot, sync.devices]);


  // Only where this ADE can read this computer's routes (not hosted web).
  const routesReadable = routesAvailable();

  return (
    // Clip to the sheet's own corners, whatever radius the theme gives it, so
    // the coloured header never pokes past the curve. Menus portal out, so
    // nothing that should overflow is cut.
    <div className="ade-cx-panel" style={PANEL_FRAME_STYLE}>
      <AccountHeader githubStatus={githubStatus} onNavigate={goToAccount} onClose={onClose} />

      <div style={{ padding: "12px 12px 0" }}>
        <ThisMacCard
          sync={sync}
          sessionState={accountSessionState(accountStatus)}
          hidePairing
          statusSlot={(
            <>
              <ThisComputerStatus
                accountSignedIn={accountStatus.signedIn}
                onAccountMachinesChanged={reloadAccountMachines}
                hideHealthy
              />
              <HostReachabilityCheck
                leading={sync.isRemoteBound || !routesReadable ? undefined : (
                  <ThisComputerRouteBadges accountMachines={accountMachines?.machines} />
                )}
              />
            </>
          )}
        />
      </div>

      <div style={{ padding: "12px 12px 0" }}>
        <div role="tablist" aria-label="Connections" className="ade-cx-tabs">
          {TABS.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              aria-label={activeTabs[key] ? `${label}, active connection` : label}
              onClick={() => setTab(key)}
              className="ade-cx-tab"
            >
              <Icon size={15} weight={tab === key ? "bold" : "regular"} />
              {label}
              {activeTabs[key] ? <span aria-hidden title="Active connection" className="ade-cx-tab-dot" /> : null}
            </button>
          ))}
        </div>
      </div>

      <div style={{ overflowY: "auto", padding: 12 }} data-onboarding-anchor={`connections-${tab}`}>
        {tab === "machines" ? (
          <RemoteTargetList
            onDisconnectRequested={onDisconnectRequested}
            onRemoveRequested={onRemoveRequested}
            accountMachines={accountMachines?.machines}
            accountMachinesState={accountMachines?.state}
            accountSignedIn={accountStatus.signedIn}
            onAccountRequested={goToAccount}
            onAccountMachinesChanged={reloadAccountMachines}
            onOpenCloudSettings={goToCloudSettings}
            thisComputerOffline={thisComputerOffline}
            accountEmail={accountStatus.email ?? null}
            focusMachineKey={machineId}
            sectionOverrides={machineSectionOverridesProp}
            thisComputerCode={sync.isRemoteBound || !canShowPairingCode(sync) ? null : <ThisComputerPairingCode sync={sync} />}
          />
        ) : null}
        {tab === "mobile" ? (
          <PhoneConnectionsTab sync={sync} confirmRevoke={confirmRevoke} />
        ) : null}
        {tab === "web" ? (
          <WebConnectionsTab
            sync={sync}
            accountSignedIn={accountStatus.signedIn}
            confirmRevoke={confirmRevoke}
            onAccountRequested={goToAccount}
          />
        ) : null}
      </div>
    </div>
  );
}
