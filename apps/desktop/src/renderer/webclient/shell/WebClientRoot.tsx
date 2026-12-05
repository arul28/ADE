import { createAccountSentPromptHistory, SentPromptHistoryContext } from "../../components/chat/chatPromptHistory";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseDeeplink, type DeeplinkTarget } from "../../../shared/deeplinks";
import type { WebClientEnvironmentRecord, WebRelayAccess, AdeSyncClient } from "../sync";
import type { OpenProjectBinding } from "../../../shared/types";
import { WebClientEnvStore } from "../sync";
import {
  BrowserAccountClient,
  browserAccountIsSignedIn,
  type BrowserAccountSnapshot,
} from "../account/client";
import {
  accountLeaseOwnerForActiveConnection,
  reconcileActiveAccountLease,
} from "../account/leaseMonitor";
import type { FederatedWebAdapter } from "../adapter/federated";
import {
  WebWorkspaceProvider,
  type WebWorkspaceContextValue,
} from "../workspace/WebWorkspaceContext";
import type { WebMachineEntry } from "../workspace/webWorkspaceModel";
import { WebMachineSessionManager } from "../workspace/WebMachineSessionManager";
import { mergeWebMachines, relayMachineKeyFromUrl, webMachineCatalogKeys } from "../workspace/webWorkspaceModel";
import { machineCatalogKey } from "../workspace/machineIdentity";
import { createAccountNamespace } from "../adapter/account";
import type { ClerkSignInSetup } from "../account/useClerkSignIn";
import { WEB_CLIENT_SIGN_IN_PATH, WEB_CLIENT_SIGN_IN_RETURN_PATH } from "../../../shared/webClientUrl";
import { parseOpenTarget, parseWebPath } from "./webRoutes";
import { readPendingTarget, stashPendingTarget } from "./pendingTarget";
import {
  WEB_CLOUD_SETTINGS_PATH,
  cloudLinkFromSearch,
  peekCloudLink,
  stashCloudLink,
  stripCloudLinkParams,
  takeCloudLink,
} from "./cloudPlanLink";
import {
  findOwnerMachine,
  isOwnedOrAccountLink,
  matchOwnedProject,
  navigateMountedApp,
  ownedLinkStageText,
  ownershipOfTarget,
  resolveChatLink,
  resolveOwnedLink,
  type OwnedLinkResult,
} from "./ownedLinkResolution";
import { accountProjectIdOfTarget } from "../../../shared/deeplinks";
import type { WebOwnedLinkState } from "../workspace/WebWorkspaceContext";
import { ProgressScreen, ScreenShell } from "./ScreenShell";
import { installSessionLifecycleChrome } from "./sessionLifecycleChrome";
import { primaryButton } from "./shellTokens";
// Not from `state/repositoryScope`: that module pulls the app store into the
// signed-out page.
import { requirePin } from "../../lib/requirePin";
import { clearWebAppNavigation } from "../adapter/appNavigation";
import { showToast } from "../../components/app/toast/toastStore";
import { claimWindowStripForAccount } from "../../components/app/windowStripStorage";
import { BRAND } from "../../../shared/brand";
import { captureWebClientOpened, captureWebPreConnectStep, webSignupEntry, webSignupSource } from "../preConnectAnalytics";

async function loadFederatedAdapter(
  manager: WebMachineSessionManager,
  accountClient: BrowserAccountClient,
  accountKey: string,
  fallbackClient: AdeSyncClient,
  openOwnedDeeplink: (url: string) => Promise<boolean>,
): Promise<FederatedWebAdapter> {
  const module = await import("../adapter/federated");
  return module.createFederatedWebAdapter({
    manager,
    accountClient,
    accountKey,
    fallbackClient,
    openOwnedDeeplink,
  });
}

/**
 * Loads the app's full stylesheet. The entry ships only `gate.css` (the boot
 * screens and the sign-in card), so the workspace waits for this before its
 * first render. Callers start it before the app's own modules: stylesheets
 * apply in the order their links are added, and the app's stylesheet came
 * ahead of every chunk stylesheet when the entry carried it.
 */
function loadAppStylesheet(): Promise<unknown> {
  return import("../../index.css");
}

/**
 * Target -> route mapping. It imports the settings manifest (with the MCP
 * catalogue), so only a signed-in boot loads it; the signed-out page only
 * parses links.
 */
function loadTargetPaths(): Promise<typeof import("./webTargetPaths")> {
  return import("./webTargetPaths");
}

async function loadAppRoot(
  accountClient: BrowserAccountClient,
  options: { standaloneSettings?: boolean } = {},
): Promise<React.ComponentType> {
  const [, { App }, { RendererErrorBoundary }, { useAppStore }, { WebOwnedLinkBanner }, { WebCloudPlanLink }] = await Promise.all([
    loadAppStylesheet(),
    import("../../components/app/App"),
    import("../../components/app/RendererErrorBoundary"),
    import("../../state/appStore"),
    import("./WebOwnedLinkBanner"),
    import("./WebCloudPlanLink"),
  ]);
  try {
    useAppStore.getState().applyAutoSizeChatFontOnLargeScreenIfNotOverridden();
  } catch {
    // The persisted/default font size remains usable in hardened browsers.
  }
  // With no project open, /settings shows only when Settings is open on its own
  // (as the top bar's Settings button opens it); otherwise the welcome page stays in front.
  if (options.standaloneSettings) useAppStore.getState().setStandaloneSettingsOpen(true);
  return function MountedApp() {
    return (
      <RendererErrorBoundary>
        <WebOwnedLinkBanner />
        <App />
        <WebCloudPlanLink accountClient={accountClient} />
      </RendererErrorBoundary>
    );
  };
}

/**
 * Starts downloading the signed-in workspace. Module imports are cached, so the
 * later awaits in `installFederatedAdapter` and `loadAppRoot` resolve at once.
 * Only called when a stored session says the workspace is coming.
 */
function preloadWorkspaceModules(): void {
  void Promise.all([
    loadAppStylesheet(),
    loadTargetPaths(),
    import("../adapter/federated"),
    import("../../components/app/App"),
    import("../../components/app/RendererErrorBoundary"),
    import("../../state/appStore"),
  ]).catch(() => undefined);
}

const ACCOUNT_LEASE_CHECK_INTERVAL_MS = 30_000;
/**
 * Where a boot with nothing to restore lands. The shared App renders its
 * project welcome surface on any app route while no project is open, so the
 * hosted client has no separate landing route — and no Hub.
 */
const WELCOME_PATH = "/work";
/**
 * ADE's own sign-in card for ADE Web's signed-out page. Undefined when this build
 * has no Clerk configuration; the card then shows its one button.
 */
function webClerkSignInSetup(accountClient: BrowserAccountClient, resumeOAuth: boolean, landingUrl: string): ClerkSignInSetup | undefined {
  const fapiBase = accountClient.clerkFrontendApiBase();
  if (!fapiBase) return undefined;
  return {
    fapiBase,
    fresh: accountClient.signedOutByUser(),
    oauthReturnUrl: `${window.location.origin}${WEB_CLIENT_SIGN_IN_RETURN_PATH}`,
    resumeOAuth,
    landingUrl,
    signupOrigin: { surface: "web_client", source: webSignupSource(), entry: webSignupEntry() },
    finish: async (decorate) => {
      await accountClient.startSignIn({ clerkSessionReady: true, decorateAuthorizeUrl: decorate });
    },
  };
}

/** The computer a `/sign-in?continue=` page finishes a sign-in for (`withWebSignInSurface`); a suggestion the account server checks. */
function handoffSignupSurface(search: string): "desktop" | "cli" | null {
  const surface = new URLSearchParams(search).get("surface");
  return surface === "desktop" || surface === "cli" ? surface : null;
}

/** Retired routes that must not survive a reload. */
const LEGACY_PATHS = new Set(["/pair", "/hub"]);
const APP_ROUTE_ROOTS = [
  "/home",
  "/work",
  // Activity is a modal, but its pathname is a real deep link the shell turns
  // back into one. Without these two a hard reload on the hosted client drops
  // the user at the sign-in shell instead of the app.
  "/activity",
  "/attention",
  "/lanes",
  "/files",
  "/prs",
  "/history",
  "/automations",
  "/cto",
  "/settings",
  "/chats",
  // Lanes other accounts share with me: works with no machine of my own.
  "/shared",
  // DAEX Scouts: account data, listed with no computer of my own.
  "/bots",
];

function isAppRoute(pathname: string): boolean {
  return APP_ROUTE_ROOTS.some((root) => pathname === root || pathname.startsWith(`${root}/`));
}

function accountEnvironmentOwner(snapshot: BrowserAccountSnapshot): string | null {
  return browserAccountIsSignedIn(snapshot.state) ? snapshot.userId : null;
}

function accountWorkspaceKey(snapshot: BrowserAccountSnapshot): string {
  return browserAccountIsSignedIn(snapshot.state) && snapshot.userId?.trim()
    ? snapshot.userId.trim()
    : "signed-out";
}

function environmentsVisibleToOwner(
  environments: WebClientEnvironmentRecord[],
  ownerUserId: string | null,
): WebClientEnvironmentRecord[] {
  if (!ownerUserId) return environments;
  return environments.filter((environment) => (
    environment.accountOwnerUserId == null
    || environment.accountOwnerUserId === ownerUserId
  ));
}

function relayAccessFromAccount(
  account: BrowserAccountSnapshot,
  getAccessToken: () => Promise<string>,
): WebRelayAccess {
  if (browserAccountIsSignedIn(account.state) && account.userId) {
    return {
      kind: "signed_in",
      userId: account.userId,
      hostDeviceIds: account.machines.flatMap((machine) => machine.deviceId ? [machine.deviceId] : []),
      getAccessToken,
    };
  }
  return { kind: "signed_out" };
}

type Phase =
  | { kind: "signing-in" }
  /** `done` lists the finished steps of a link that is opening, oldest first. */
  | { kind: "booting"; message: string; title?: string; done?: readonly string[] }
  | { kind: "signed-out"; SignIn: React.ComponentType }
  | { kind: "ready"; AppRoot: React.ComponentType }
  | { kind: "error"; message: string };

export function WebClientRoot({
  client,
  accountClient: providedAccountClient,
  initialAccount,
  initialWasCallback,
  initialPendingTarget,
}: {
  client: AdeSyncClient;
  accountClient?: BrowserAccountClient;
  /** Supplied by `WebClientBoot` after it already completed `accountClient.bootstrap()`. */
  initialAccount?: BrowserAccountSnapshot;
  initialWasCallback?: boolean;
  initialPendingTarget?: DeeplinkTarget | null;
}) {
  const [accountClient] = useState(
    () => providedAccountClient ?? new BrowserAccountClient(),
  );
  // The catalog cache is its own store instance: it holds no credentials, so it
  // must not wait behind the sync client's environment/trust bookkeeping.
  const [catalogStore] = useState(() => new WebClientEnvStore());
  const [sessionManager] = useState(
    () => new WebMachineSessionManager(client, accountClient, undefined, catalogStore),
  );
  const [phase, setPhase] = useState<Phase>(() => (
    initialAccount
      ? { kind: "booting", message: "Opening your projects…" }
      : window.location.pathname === "/account/callback"
        ? { kind: "signing-in" }
        : { kind: "booting", message: "Restoring your workspace…" }
  ));
  const [account, setAccount] = useState<BrowserAccountSnapshot>(
    () => initialAccount ?? accountClient.getSnapshot(),
  );
  const promptHistoryAccountId = accountEnvironmentOwner(account);
  const sentPromptHistory = useMemo(() => createAccountSentPromptHistory(promptHistoryAccountId), [promptHistoryAccountId]);
  const [workspaceSnapshot, setWorkspaceSnapshot] = useState(
    () => sessionManager.getSnapshot(),
  );
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const [connectingMachineKey, setConnectingMachineKey] = useState<string | null>(null);
  const [workspaceNotice, setWorkspaceNotice] = useState<string | null>(null);
  const [ownedLink, setOwnedLink] = useState<WebOwnedLinkState | null>(null);
  const ownedLinkRunRef = useRef(0);
  const [federatedAdapter, setFederatedAdapter] = useState<FederatedWebAdapter | null>(null);
  const [activeAdapterGeneration, setActiveAdapterGeneration] = useState(0);
  // Remounting the app tree is reserved for a genuinely different workspace —
  // a new federated adapter, i.e. a different account, where `window.ade`
  // itself is replaced. Switching tabs swaps the adapter *behind* the stable
  // surface proxy, and the proxy re-attaches every unpinned subscription to the
  // newly displayed adapter (see `setCurrentAdapter` in adapter/federated.ts),
  // so the tree stays mounted and keeps its per-tab state.
  const [workspaceGeneration, setWorkspaceGeneration] = useState(0);
  const federatedAdapterRef = useRef<FederatedWebAdapter | null>(null);
  const federatedAccountKeyRef = useRef<string | null>(null);
  const federatedAdapterDisposeRef = useRef<() => void>(() => {});
  const federatedAdapterGenerationRef = useRef(0);
  const initialBootRef = useRef({
    account: initialAccount,
    wasCallback: initialWasCallback,
    pendingTarget: initialPendingTarget,
  });
  const accountRef = useRef(account);
  const pendingTargetRef = useRef<DeeplinkTarget | null>(null);
  // Set by the signed-in boot, before the workspace mounts.
  const targetPathRef = useRef<((target: DeeplinkTarget) => string) | null>(null);
  const workspaceSnapshotRef = useRef(workspaceSnapshot);
  accountRef.current = account;
  workspaceSnapshotRef.current = workspaceSnapshot;
  // A directory read anywhere (a repository tab connecting its copies in the
  // background) can bring new machines; the copies lists join a live
  // connection to its account machine through this list, so keep it current.
  // Pruning of removed/forgotten environments runs in the effect below after
  // `applyAccountPrivacy` is declared.
  useEffect(() => accountClient.onMachinesChanged(() => setAccount(accountClient.getSnapshot())), [accountClient]);
  // Every surface's "Updating <machine>…" follows the directory's install
  // announcements from this list too (a machine updated from the phone).
  // Loaded after the first screen: the module brings the account and machine
  // state with it, which would put the first load past its size budget
  // (`scripts/check-webclient-entry.mjs`). The list goes with when this effect
  // saw it, so a list another screen read meanwhile isn't replaced. A load that
  // fails (a dropped connection) is tried again a few times. An empty list has
  // nothing to say until one with machines was noted, so a signed-out visitor
  // never downloads the module.
  const machinesNotedRef = useRef(false);
  useEffect(() => {
    const machines = account.machines;
    if (machines.length === 0 && !machinesNotedRef.current) return;
    machinesNotedRef.current = true;
    const readAtMs = Date.now();
    let current = true;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const note = (attempt: number) => {
      void import("../../components/remoteTargets/useMachineUpdatingState")
        .then(({ noteAccountMachinesForUpdating }) => {
          if (current) noteAccountMachinesForUpdating(machines, readAtMs);
        })
        .catch((error: unknown) => {
          console.warn("[ade-web] couldn't load the machine update status", error);
          if (current && attempt < 3) retry = setTimeout(() => note(attempt + 1), 5_000 * 4 ** attempt);
        });
    };
    note(0);
    return () => {
      current = false;
      if (retry) clearTimeout(retry);
    };
  }, [account.machines]);

  const applyAccountPrivacy = useCallback(async (
    snapshot: BrowserAccountSnapshot,
    options?: { preserveOnError?: boolean },
  ): Promise<WebClientEnvironmentRecord[] | null> => {
    const ownerUserId = accountEnvironmentOwner(snapshot);
    // Cached project names are account data too: drop another account's before
    // this one's recents are allowed to paint.
    try {
      await catalogStore.pruneMachineCatalogs(ownerUserId);
    } catch {
      // Without browser storage there is nothing cached to leak.
    }
    await sessionManager.hydrateCatalogs(ownerUserId);
    try {
      const result = await client.pruneAccountOwnedEnvironments(ownerUserId);
      setWorkspaceNotice(null);
      // Prune environments and catalogs for computers removed or forgotten on
      // another device so they never linger as "Remembered in this browser".
      const activeKeys = new Set(snapshot.machines.map((machine) => machine.machineKey.trim().toLowerCase()));
      const activeDeviceIds = new Set(snapshot.machines.flatMap((machine) => (machine.deviceId?.trim() ? [machine.deviceId.trim()] : [])));
      const droppedEntries = [
        ...(snapshot.removed ?? []),
        ...(snapshot.forgotten ?? []),
      ].filter((entry) => {
        const key = entry.machineKey.trim().toLowerCase();
        const deviceId = entry.deviceId?.trim() || null;
        return !activeKeys.has(key) && !(deviceId && activeDeviceIds.has(deviceId));
      });
      let keptEnvironments = result.environments;
      if (droppedEntries.length > 0 && snapshot.state === "signed_in") {
        const droppedKeys = new Set(droppedEntries.map((entry) => entry.machineKey.trim().toLowerCase()));
        const droppedDeviceIds = new Set(droppedEntries.flatMap((entry) => (entry.deviceId?.trim() ? [entry.deviceId.trim()] : [])));
        const staleEnvs = keptEnvironments.filter((env) => {
          const deviceMatch = Boolean(env.hostDeviceId?.trim() && droppedDeviceIds.has(env.hostDeviceId.trim()));
          const relayKey = relayMachineKeyFromUrl(env.machineKeyUrl)?.toLowerCase() ?? null;
          const keyMatch = Boolean(relayKey && droppedKeys.has(relayKey));
          return deviceMatch || keyMatch;
        });
        for (const stale of staleEnvs) {
          await sessionManager.forgetEnvironment(stale.envId).catch((error: unknown) => {
            console.warn("[ade-web] couldn't forget removed machine environment", error);
          });
          sessionManager.forgetCatalog(machineCatalogKey(stale));
        }
        for (const entry of droppedEntries) {
          sessionManager.forgetCatalog(`account:${entry.machineKey}`);
          if (entry.deviceId?.trim()) {
            sessionManager.forgetCatalog(machineCatalogKey({ hostDeviceId: entry.deviceId.trim() }));
          }
        }
        if (staleEnvs.length > 0) {
          const staleIds = new Set(staleEnvs.map((env) => env.envId));
          keptEnvironments = keptEnvironments.filter((env) => !staleIds.has(env.envId));
        }
      }
      try {
        await client.adoptDirectoryTailnetRoutes(snapshot.machines, ownerUserId, snapshot.relayBaseUrls);
      } catch (error) {
        // The saved routes stay as they were; the next directory read tries again.
        console.warn("[ade-web] couldn't update saved Tailscale routes", error);
      }
      return environmentsVisibleToOwner(keptEnvironments, ownerUserId);
    } catch {
      setWorkspaceNotice(
        "Browser-saved machines are temporarily unavailable. Account machines can still connect.",
      );
      return options?.preserveOnError ? null : [];
    }
  }, [catalogStore, client, sessionManager]);

  const refreshVisibleEnvironments = useCallback(async () => {
    const environments = await sessionManager.refreshEnvironments();
    const visible = environmentsVisibleToOwner(
      environments,
      accountEnvironmentOwner(accountRef.current),
    );
    sessionManager.replaceEnvironments(visible);
    return visible;
  }, [sessionManager]);

  // Whenever the account directory reports newly removed or forgotten machines
  // (e.g. removed from another client while this browser tab is open), prune
  // any matching browser environments and catalogs immediately.
  const droppedSignature = useMemo(() => [
    ...(account.removed ?? []).map((entry) => `r:${entry.machineKey}:${entry.deviceId ?? ""}`),
    ...(account.forgotten ?? []).map((entry) => `f:${entry.machineKey}:${entry.deviceId ?? ""}`),
  ].join("|"), [account.forgotten, account.removed]);
  useEffect(() => {
    if (account.state !== "signed_in" || !droppedSignature) return;
    let cancelled = false;
    void applyAccountPrivacy(account, { preserveOnError: true }).then((visible) => {
      if (!cancelled && visible !== null) sessionManager.replaceEnvironments(visible);
    });
    return () => { cancelled = true; };
    // Keyed on droppedSignature + signed-in owner so unrelated state changes do not re-run privacy pruning.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.state, account.userId, droppedSignature, applyAccountPrivacy, sessionManager]);

  useEffect(() => sessionManager.subscribe(setWorkspaceSnapshot), [sessionManager]);

  const connectMachineEntry = useCallback(async (machine: WebMachineEntry): Promise<string> => {
    if (machine.session?.state === "live") return machine.session.targetId;
    if (machine.environment) {
      await sessionManager.connectEnvironment(machine.environment.envId);
      return machine.environment.envId;
    }
    if (machine.accountMachine) {
      setConnectingMachineKey(machine.accountMachine.machineKey);
      try {
        const session = await sessionManager.connectAccountMachine(machine.accountMachine);
        await refreshVisibleEnvironments();
        return session.targetId;
      } finally {
        setConnectingMachineKey(null);
      }
    }
    throw new Error(`This machine has no connection ${BRAND.NAME} Web can dial.`);
  }, [refreshVisibleEnvironments, sessionManager]);

  /** The account's machines merged with the live sessions, read fresh. */
  const currentMachines = useCallback(() => mergeWebMachines({
    accountMachines: accountClient.getSnapshot().machines,
    snapshot: sessionManager.getSnapshot(),
    relayBaseUrls: accountClient.getRelayBaseUrls(),
    forgottenMachines: accountClient.getSnapshot().forgotten,
    removedMachines: accountClient.getSnapshot().removed,
  }), [accountClient, sessionManager]);

  const clearPendingTarget = useCallback(() => {
    pendingTargetRef.current = null;
    stashPendingTarget(null);
  }, []);

  /**
   * Record an owned link's outcome. Returns the route to land on (its item,
   * or its project when only the item is gone), or null to stay where the
   * person was with the link still pending.
   */
  const settleOwnedLink = useCallback((result: OwnedLinkResult): string | null => {
    if (result.ok) {
      setOwnedLink(null);
      clearPendingTarget();
      return result.path;
    }
    setOwnedLink({ status: "failed", failure: result.failure });
    if (!result.failure.projectPath) return null;
    clearPendingTarget();
    return result.failure.projectPath;
  }, [clearPendingTarget]);

  /**
   * Open an owned link on its machine and project (see ownedLinkResolution.ts).
   * `onStage` reports each step; the result is the route or the failure.
   */
  const resolveOwnedTarget = useCallback(async (
    linkTarget: DeeplinkTarget,
    adapter: FederatedWebAdapter,
    onStage: (message: string) => void,
  ): Promise<OwnedLinkResult | null> => {
    let target = linkTarget;
    const linkOwnership = ownershipOfTarget(linkTarget);
    const laneMachineGone = linkOwnership
      ? !findOwnerMachine(currentMachines(), linkOwnership.accountMachineKey)
      : accountProjectIdOfTarget(linkTarget) != null;
    if (linkTarget.kind === "lane" && laneMachineGone) {
      // An ADE Cloud lane whose computer is gone: the account keeps it, with
      // New computer and Delete, on Settings › ADE Cloud, never "a computer
      // that isn't in your ADE account". This runs before the account-project
      // step, which would open the repository or another copy instead.
      const { cloudKeptLaneSettingsPath, isCloudLaneKeptWithoutComputer } = await import("../../components/cloudLane/cloudLaneActions");
      if (await isCloudLaneKeptWithoutComputer(linkTarget.laneId)) {
        return { ok: true, path: cloudKeptLaneSettingsPath(linkTarget.laneId), targetId: "", projectId: "" };
      }
    }
    if (accountProjectIdOfTarget(target)) {
      // The link names an account project (L33): the account list picks a
      // copy on a computer that is online, follows a merge, or says the
      // project is gone. With no copy online, the repository opens on ADE
      // Cloud, as on the desktop.
      const list = await accountClient.readAccountProjects().catch(() => ({ state: "not_loaded" as const, projects: [] as [] }));
      const online = accountClient.getSnapshot().machines
        .filter((machine) => machine.online)
        .map((machine) => machine.machineKey);
      const { accountProjectLinkStep } = await import("./accountProjectLink");
      const step = accountProjectLinkStep(target, list, online);
      // A chat link with no copy online goes on to its own route below: its
      // saved copy, or why it can't open.
      const chatLinkGoesOn = step.kind === "stop" && step.noCopy != null && linkTarget.kind === "session" && linkOwnership != null;
      if (step.kind === "stop" && !chatLinkGoesOn) {
        if (step.noCopy) {
          const { useAppStore } = await import("../../state/appStore");
          const { adeCloudProjectForTabId } = await import("../../state/adeCloudTabs");
          await useAppStore.getState().openAdeCloudProject(adeCloudProjectForTabId(step.noCopy.id, step.noCopy.name)).catch(() => undefined);
          return { ok: false, failure: { ...step.failure, projectPath: WELCOME_PATH } };
        }
        return { ok: false, failure: step.failure };
      }
      if (step.kind === "go") target = step.target;
    }
    const ownership = ownershipOfTarget(target);
    if (!ownership) return null;
    // The binding the link opened; the existence checks ask that machine.
    let openedBinding: OpenProjectBinding | null = null;
    const ownedTarget = target;
    const openOwned = () => resolveOwnedLink(ownedTarget, ownership, {
      machines: currentMachines,
      directoryUnavailable: () => accountClient.getSnapshot().state === "directory_unavailable",
      connect: connectMachineEntry,
      catalog: (targetId) => sessionManager.getSession(targetId)?.projects ?? [],
      // The manager skips the switch when the project is already the open
      // one, and the adapter still has to bind the tab to it.
      openProject: async (targetId, projectId) => {
        openedBinding = await adapter.openProject(targetId, projectId);
      },
      sessionExists: async (sessionId) => {
        // The owning project was just opened. Authoritative, so null is "gone"
        // and a host that cannot answer rejects instead.
        const pin = requirePin(openedBinding);
        return await answerWithin(
          adapter.ade.sessions.get(sessionId, pin, { authoritative: true }).then((detail) => detail != null),
        );
      },
      laneExists: async (laneId) => {
        const pin = requirePin(openedBinding);
        return await answerWithin(
          adapter.ade.lanes.list({ includeArchived: true, includeStatus: false }, pin).then((lanes) => {
            // A project always has its primary lane; an empty list is a read
            // that fell back, not an answer.
            if (!Array.isArray(lanes) || lanes.length === 0) return null;
            return lanes.some((lane) => lane.id === laneId);
          }),
        );
      },
      onStage: (stage) => onStage(ownedLinkStageText(stage)),
    });
    if (ownedTarget.kind !== "session") return await openOwned();
    // A chat link takes the shared saved-chat route, as Activity rows do.
    const { openSavedChatOnWeb, webSavedChatReads } = await import("../adapter/savedChatOnWeb");
    let readFailed = false;
    return await resolveChatLink(ownedTarget, ownership, {
      ...webSavedChatReads(accountClient, () => { readFailed = true; }),
      machineOnline: (findOwnerMachine(currentMachines(), ownership.accountMachineKey)?.status ?? "offline") !== "offline",
      openOwned,
      openSavedChat: (copy) => openSavedChatOnWeb(accountClient, copy, { laneId: ownedTarget.laneId ?? null, source: "deeplink" }),
      readFailed: () => readFailed,
    });
  }, [accountClient, connectMachineEntry, currentMachines, sessionManager]);

  /** Filled once `retryOwnedLink` exists; the adapter is built before it is. */
  const openOwnedDeeplinkRef = useRef<(url: string) => Promise<boolean>>(async () => false);

  const reconnectLastActiveMachine = useCallback(async () => {
    const machineKey = sessionManager.getLastActiveMachineKey();
    if (!machineKey) return;
    const machine = mergeWebMachines({
      accountMachines: accountRef.current.machines,
      snapshot: sessionManager.getSnapshot(),
      relayBaseUrls: accountClient.getRelayBaseUrls(),
      forgottenMachines: accountRef.current.forgotten,
      removedMachines: accountRef.current.removed,
    }).find((entry) => entry.key === machineKey);
    if (!machine || machine.session) return;
    try {
      await connectMachineEntry(machine);
    } catch {
      // The welcome surface still lists this machine's cached projects, and
      // opening one dials it again with the failure in view.
    }
  }, [accountClient, connectMachineEntry, sessionManager]);

  const installFederatedAdapter = useCallback(async (
    snapshot: BrowserAccountSnapshot,
    options: { restore?: boolean } = {},
  ): Promise<{
    adapter: FederatedWebAdapter;
    restored: "project" | "chats" | null;
  }> => {
    const accountKey = accountWorkspaceKey(snapshot);
    const existing = federatedAdapterRef.current;
    if (existing && federatedAccountKeyRef.current === accountKey) {
      return { adapter: existing, restored: null };
    }
    // Another account's workspace: a saved chat the last one asked to open
    // (its app never mounted to take it) is not this one's.
    clearWebAppNavigation();

    const generation = ++federatedAdapterGenerationRef.current;
    federatedAdapterDisposeRef.current();
    federatedAdapterDisposeRef.current = () => {};
    federatedAdapterRef.current?.dispose();
    federatedAdapterRef.current = null;
    federatedAccountKeyRef.current = null;
    setFederatedAdapter(null);

    const adapter = await loadFederatedAdapter(
      sessionManager,
      accountClient,
      accountKey,
      client,
      (url) => openOwnedDeeplinkRef.current(url),
    );
    if (federatedAdapterGenerationRef.current !== generation) {
      adapter.dispose();
      throw new Error("The browser account changed while restoring its workspace.");
    }

    federatedAdapterRef.current = adapter;
    federatedAccountKeyRef.current = accountKey;
    federatedAdapterDisposeRef.current = adapter.subscribeActiveAdapter(() => {
      setActiveAdapterGeneration((current) => current + 1);
    });
    setFederatedAdapter(adapter);
    setWorkspaceGeneration((current) => current + 1);
    window.ade = adapter.ade;
    // A link owned by another machine or project skips the restore: dialing the
    // last machine and reopening its project would only be undone.
    const restored = options.restore === false ? null : await adapter.restore();
    // The last project could not reopen (its computer did not wake or answer): say so on the page it falls back to.
    const restoreFailure = adapter.takeRestoreFailure();
    if (restoreFailure) {
      showToast({ tone: "error", title: `Couldn't reopen ${restoreFailure.projectName}`, message: `${restoreFailure.message.trim().replace(/[.!?…]?$/, ".")} Open it again from its tab or project page.` });
    }
    return { adapter, restored };
  }, [accountClient, client, sessionManager]);

  const relayAccess = useMemo(
    () => relayAccessFromAccount(account, () => accountClient.getAccessToken()),
    [account, accountClient],
  );

  useEffect(() => {
    sessionManager.setRelayAccess(relayAccess);
  }, [relayAccess, sessionManager]);

  useEffect(() => {
    let disposed = false;
    let checkInFlight = false;
    const checkLeases = async () => {
      if (disposed || checkInFlight) return;
      checkInFlight = true;
      try {
        for (const session of workspaceSnapshotRef.current.sessions) {
          if (session.state !== "live" && session.state !== "reconnecting") continue;
          const expectedOwnerUserId = accountLeaseOwnerForActiveConnection({
            environment: session.environment,
            endpoint: session.status.endpoint,
            relayAccess,
          });
          const syncClient = sessionManager.getClient(session.targetId);
          if (!expectedOwnerUserId || !syncClient) continue;
          const result = await reconcileActiveAccountLease({
            accountClient,
            syncClient,
            expectedOwnerUserId,
          });
          if (result.state !== "revoked") continue;
          setAccount(result.snapshot);
          const visible = (await applyAccountPrivacy(result.snapshot)) ?? [];
          sessionManager.replaceEnvironments(visible);
          await installFederatedAdapter(result.snapshot);
          break;
        }
      } catch {
        // A transient refresh/storage failure is retried on the next lease check.
      } finally {
        checkInFlight = false;
      }
    };
    void checkLeases();
    const interval = window.setInterval(
      () => void checkLeases(),
      ACCOUNT_LEASE_CHECK_INTERVAL_MS,
    );
    return () => {
      disposed = true;
      window.clearInterval(interval);
    };
  }, [
    accountClient,
    applyAccountPrivacy,
    installFederatedAdapter,
    relayAccess,
    sessionManager,
  ]);

  const displayedTargetId = federatedAdapter?.getDisplayedTargetId() ?? null;
  const activeLifecycleClient = displayedTargetId
    ? sessionManager.getClient(displayedTargetId)
    : null;
  useEffect(() => {
    if (!activeLifecycleClient) return;
    return installSessionLifecycleChrome(activeLifecycleClient);
  }, [activeLifecycleClient, displayedTargetId]);

  const retryDirectory = useCallback(async () => {
    setDirectoryLoading(true);
    try {
      const snapshot = await accountClient.loadMachines();
      setAccount(snapshot);
      const visible = await applyAccountPrivacy(snapshot, { preserveOnError: true });
      if (visible !== null) sessionManager.replaceEnvironments(visible);
      await installFederatedAdapter(snapshot);
    } finally {
      setDirectoryLoading(false);
    }
  }, [accountClient, applyAccountPrivacy, installFederatedAdapter, sessionManager]);

  useEffect(() => {
    let disposed = false;

    void (async () => {
      let path = window.location.pathname;
      const landingUrl = window.location.href;
      let resumeOAuth = false;
      let wasCallback = initialBootRef.current.wasCallback ?? path === "/account/callback";
      let snapshot: BrowserAccountSnapshot;
      if (initialBootRef.current.account) {
        pendingTargetRef.current = initialBootRef.current.pendingTarget ?? readPendingTarget();
        snapshot = initialBootRef.current.account;
      } else {
        // A plan picked on ADE's website (`?cloudPlan=`) or a return from Stripe
        // (`?cloudReturn=`): kept through the sign-in, then out of the address bar.
        const cloudLinkInUrl = cloudLinkFromSearch(window.location.search);
        if (cloudLinkInUrl) stashCloudLink(cloudLinkInUrl);
        stripCloudLinkParams();
        if (LEGACY_PATHS.has(window.location.pathname)) {
          window.history.replaceState(null, "", "/");
        }
        path = window.location.pathname;
        const signInRoute = path === WEB_CLIENT_SIGN_IN_PATH || path === WEB_CLIENT_SIGN_IN_RETURN_PATH;
        // A sign-in started on a computer (the desktop app, `ade login`) opens
        // this page with its authorize URL in `?continue=`. The card signs the
        // person in to Clerk and goes on there; this browser's own ADE Web
        // session, signed in or not, plays no part.
        const handoff = signInRoute ? accountClient.signInHandoff(window.location.search) : null;
        const handoffFapiBase = handoff ? accountClient.clerkFrontendApiBase() : null;
        if (handoff && handoffFapiBase) {
          const { WebSignInScreen } = await import("../../components/onboarding/WebSignInGate");
          if (disposed) return;
          const account = createAccountNamespace(accountClient);
          Object.assign(window.ade, {
            account: {
              ...account,
              // The card's fallback button (Clerk unreachable) must finish the
              // computer's sign-in on Clerk's own page, not sign this browser in
              // to ADE Web.
              startLogin: async () => {
                window.location.assign(handoff.hostedUrl);
                return {
                  sessionId: "browser-redirect",
                  authorizeUrl: handoff.hostedUrl,
                  expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
                };
              },
            },
          });
          // `?surface=` goes along to Google, GitHub or Apple and back, where a new account is made.
          const handoffSurface = handoffSignupSurface(window.location.search);
          const setup: ClerkSignInSetup = {
            fapiBase: handoffFapiBase,
            fresh: handoff.fresh,
            oauthReturnUrl: `${window.location.origin}${WEB_CLIENT_SIGN_IN_RETURN_PATH}?continue=${encodeURIComponent(handoff.continueUrl)}${handoffSurface ? `&surface=${handoffSurface}` : ""}`,
            resumeOAuth: path === WEB_CLIENT_SIGN_IN_RETURN_PATH,
            ...(handoffSurface ? { signupOrigin: { surface: handoffSurface, source: webSignupSource(), entry: webSignupEntry() } } : {}),
            finish: (decorate) => {
              window.location.assign(decorate(handoff.continueUrl));
            },
          };
          setPhase({
            kind: "signed-out",
            SignIn: function ComputerSignIn() {
              return <WebSignInScreen clerk={setup} subtitle={`Sign in to finish setting up ${BRAND.NAME} on your computer.`} />;
            },
          });
          return;
        }
        resumeOAuth = path === WEB_CLIENT_SIGN_IN_RETURN_PATH;
        if (signInRoute) window.history.replaceState(null, "", WELCOME_PATH);
        const linkInUrl = path === "/open" || isAppRoute(path);
        // A link in this URL replaces any stored one. A stored link keeps its
        // own age, so revisiting ADE Web does not keep an abandoned link alive.
        const pendingTarget = path === "/open"
          ? parseOpenTarget(window.location.search)
          : isAppRoute(path)
            ? parseWebPath(`${path}${window.location.search}`)
            : readPendingTarget();
        pendingTargetRef.current = pendingTarget;
        if (linkInUrl) stashPendingTarget(pendingTarget);

        wasCallback = path === "/account/callback";
        if (!wasCallback) {
          // A stored session means the signed-in workspace is coming: start its
          // download now, alongside the session restore, instead of after it.
          void accountClient.hasPersistedSession().then((restorable) => {
            if (restorable && !disposed) preloadWorkspaceModules();
          });
        }
        snapshot = await accountClient.bootstrap();
        if (disposed) return;
      }
      setAccount(snapshot);
      const signedInUserId = browserAccountIsSignedIn(snapshot.state) ? snapshot.userId : null;
      // Sent from this page itself: no computer may be connected yet (`preConnectAnalytics.ts`).
      captureWebClientOpened(signedInUserId);
      if (wasCallback && signedInUserId) captureWebPreConnectStep("signed_in", signedInUserId);
      // A callback that lands signed-out means the sign-in genuinely failed.
      // Without this the user is dropped on the gate with no explanation.
      if (wasCallback && !browserAccountIsSignedIn(snapshot.state) && snapshot.message) {
        setWorkspaceNotice(snapshot.message);
      }
      setPhase({ kind: "booting", message: "Opening your projects…" });

      const environments = (await applyAccountPrivacy(snapshot)) ?? [];
      if (disposed) return;
      sessionManager.replaceEnvironments(environments);
      if (signedInUserId && snapshot.state === "signed_in" && snapshot.machines.length === 0 && environments.length === 0) {
        captureWebPreConnectStep("no_machine", signedInUserId);
      }
      sessionManager.setRelayAccess(
        relayAccessFromAccount(snapshot, () => accountClient.getAccessToken()),
      );

      if (!browserAccountIsSignedIn(snapshot.state)) {
        // The sign-in card needs only the account namespace. The workspace router
        // and the last-machine reconnect wait for a session, so a signed-out
        // visitor downloads neither. A pending deep link stays stashed for after
        // sign-in.
        // The sign-in card lives in its own chunk, imported here so a failed
        // download lands on the error screen with Retry instead of a blank page.
        const { WebSignInScreen } = await import("../../components/onboarding/WebSignInGate");
        if (disposed) return;
        Object.assign(window.ade, { account: createAccountNamespace(accountClient) });
        window.history.replaceState(null, "", WELCOME_PATH);
        // A link waits for the sign-in; the card says so.
        const linkWaiting = (pendingTargetRef.current ?? readPendingTarget()) != null || peekCloudLink() != null;
        const clerk = webClerkSignInSetup(accountClient, resumeOAuth, landingUrl);
        captureWebPreConnectStep("gate_viewed", null);
        setPhase({
          kind: "signed-out",
          SignIn: function SignIn() {
            return <WebSignInScreen linkWaiting={linkWaiting} clerk={clerk} />;
          },
        });
        return;
      }

      // This tab's strip of project tabs reopens only for the account that kept it.
      claimWindowStripForAccount(snapshot.userId);
      const linkTarget = pendingTargetRef.current ?? readPendingTarget();
      const ownedLinkTarget = isOwnedOrAccountLink(linkTarget) ? linkTarget : null;
      const targetPathsLoad = loadTargetPaths();
      // Awaited below; a failure there reaches the error screen with Retry.
      targetPathsLoad.catch(() => undefined);
      const installed = await installFederatedAdapter(snapshot, { restore: !ownedLinkTarget });
      if (disposed) return;
      const { targetToWebPath } = await targetPathsLoad;
      if (disposed) return;
      targetPathRef.current = targetToWebPath;
      let restored = installed.restored;
      let initialPath: string;
      // A chat, lane or PR link goes first: a plan link waiting beside it would start a checkout away from it.
      if (ownedLinkTarget) takeCloudLink();
      const cloudLink = ownedLinkTarget ? null : peekCloudLink();
      if (ownedLinkTarget) {
        // A chat, lane or PR link names its machine and project: go there, not
        // to whatever this browser had open last.
        const runId = ++ownedLinkRunRef.current;
        // Each step stays on screen, ticked, so a slow one is plain to see.
        const steps: string[] = [];
        const result = await resolveOwnedTarget(ownedLinkTarget, installed.adapter, (message) => {
          if (disposed || ownedLinkRunRef.current !== runId) return;
          const done = [...steps];
          steps.push(finishedStepText(message));
          setPhase({ kind: "booting", title: "Opening your link", message, done });
        });
        if (disposed) return;
        const landing = result ? settleOwnedLink(result) : null;
        if (landing) {
          initialPath = landing;
        } else {
          // Say what went wrong over where the person was, and keep the link
          // pending: opening its project from the welcome page still lands on it.
          restored = await installed.adapter.restore();
          if (disposed) return;
          initialPath = WELCOME_PATH;
        }
      } else if (cloudLink) {
        // ADE's website or Stripe sent the person to ADE Cloud: Settings ›
        // ADE Cloud, over whatever project came back. `WebCloudPlanLink`
        // finishes the link once the app is up. A pending link stays pending.
        initialPath = WEB_CLOUD_SETTINGS_PATH;
      } else {
        const restoredTarget = pendingTargetRef.current ?? readPendingTarget();
        // A lane shared with this account needs no machine of its own.
        // So does Settings (a Settings deep link, a kept lane's DAEX Cloud page,
        // or Integrations › GitHub from an error link).
        const settingsVisit = !restoredTarget && path === "/settings";
        // So are Scouts: the list and a resting cloud scout read from the account.
        const scoutsVisit = !restoredTarget && (path === "/bots" || path.startsWith("/bots/"));
        const machineFreeTarget = restoredTarget?.kind === "lane-share" || restoredTarget?.kind === "bot"
          || restoredTarget?.kind === "settings"
          || (!restoredTarget && path === "/shared") || settingsVisit || scoutsVisit;
        initialPath = restored || machineFreeTarget
          ? restoredTarget
            ? targetToWebPath(restoredTarget)
            : isAppRoute(path)
              ? `${path}${window.location.search}${settingsVisit ? window.location.hash : ""}`
              : WELCOME_PATH
          : WELCOME_PATH;
        if (restored || machineFreeTarget) clearPendingTarget();
      }
      window.history.replaceState(null, "", initialPath);
      // Settings (a plan link, a Settings deep link, or a reloaded Settings tab) shows on its own with no project.
      const settingsLanding = cloudLink != null
        || initialPath === "/settings"
        || initialPath.startsWith("/settings?")
        || initialPath.startsWith("/settings#");
      const AppRoot = await loadAppRoot(accountClient, { standaloneSettings: settingsLanding && restored !== "project" });
      if (!disposed) setPhase({ kind: "ready", AppRoot });
      // The Sentry session starts with the workspace, not on the signed-out page.
      if (!disposed) void import("../sentry").then((module) => module.startWebClientSentrySession()).catch(() => undefined);
      // Nothing to restore means the welcome surface is what the user sees, and
      // it has already painted from the persisted catalogs. Bringing the last
      // machine back is a background refresh, never a gate on first paint.
      if (!restored && !disposed) void reconnectLastActiveMachine();
    })().catch((error) => {
      if (disposed) return;
      setPhase({
        kind: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    });

    return () => {
      disposed = true;
      federatedAdapterGenerationRef.current += 1;
      federatedAdapterDisposeRef.current();
      federatedAdapterDisposeRef.current = () => {};
      federatedAdapterRef.current?.dispose();
      federatedAdapterRef.current = null;
      federatedAccountKeyRef.current = null;
      sessionManager.dispose();
    };
  }, [
    accountClient,
    applyAccountPrivacy,
    clearPendingTarget,
    installFederatedAdapter,
    reconnectLastActiveMachine,
    resolveOwnedTarget,
    sessionManager,
    settleOwnedLink,
  ]);

  /**
   * Whether the project tab just opened is where a pending link belongs. A link
   * without ownership opens in any project, as it always has; an owned one only
   * in its own, so picking another project on the welcome page leaves it waiting.
   */
  const pendingTargetBelongsToActiveProject = useCallback((target: DeeplinkTarget): boolean => {
    const ownership = ownershipOfTarget(target);
    if (!ownership) return true;
    const binding = federatedAdapterRef.current?.getActiveBinding() ?? null;
    if (!binding) return false;
    const machine = currentMachines().find((entry) => (
      entry.session?.targetId === binding.targetId || entry.environment?.envId === binding.targetId
    ));
    if (machine?.accountMachine?.machineKey !== ownership.accountMachineKey) return false;
    const match = matchOwnedProject(sessionManager.getSession(binding.targetId)?.projects ?? [], ownership, target);
    return match.kind === "found" && match.project.id === binding.projectId;
  }, [currentMachines, sessionManager]);

  const dismissOwnedLink = useCallback(() => {
    ownedLinkRunRef.current += 1;
    setOwnedLink(null);
    clearPendingTarget();
  }, [clearPendingTarget]);

  /**
   * Try the pending link again with the app up: progress and failure ride the
   * app banner, and success moves the mounted router to the link's route.
   */
  const retryOwnedLink = useCallback(() => {
    const target = pendingTargetRef.current ?? readPendingTarget();
    const adapter = federatedAdapterRef.current;
    if (!target || !adapter || !isOwnedOrAccountLink(target)) {
      setOwnedLink(null);
      return;
    }
    const runId = ++ownedLinkRunRef.current;
    const current = () => ownedLinkRunRef.current === runId;
    setOwnedLink({ status: "resolving", message: "Checking your computers…" });
    void (async () => {
      try {
        // The machine may have come online, or joined the account, since the
        // last try: read the directory again before deciding.
        const snapshot = await accountClient.loadMachines();
        if (!current()) return;
        setAccount(snapshot);
        sessionManager.setRelayAccess(
          relayAccessFromAccount(snapshot, () => accountClient.getAccessToken()),
        );
      } catch {
        // The cached directory still answers; a stale one is retried next time.
      }
      const result = await resolveOwnedTarget(target, adapter, (message) => {
        if (current()) setOwnedLink({ status: "resolving", message });
      });
      if (!current() || !result) return;
      const landing = settleOwnedLink(result);
      if (!landing) return;
      if (landing.startsWith("/settings")) {
        // As a settings link does in the app: leave the new-tab page, and
        // with no project open, show Settings on its own (a kept lane's link).
        const { useAppStore } = await import("../../state/appStore");
        if (!current()) return;
        const shell = useAppStore.getState();
        shell.cancelNewTab();
        if (!shell.project?.rootPath) shell.setStandaloneSettingsOpen(true);
      }
      navigateMountedApp(landing);
    })().catch((error) => {
      if (!current()) return;
      setOwnedLink({
        status: "failed",
        failure: {
          kind: "open-failed",
          title: "Couldn't open this link.",
          detail: error instanceof Error ? error.message : String(error),
          retryable: true,
          offerComputers: true,
        },
      });
    });
  }, [accountClient, resolveOwnedTarget, sessionManager, settleOwnedLink]);

  // A link inside the app (a moved chat's "Open on …") takes the same route as
  // one the visitor arrived with; progress and failure ride the app banner.
  useEffect(() => {
    openOwnedDeeplinkRef.current = async (url) => {
      const parsed = parseDeeplink(url);
      if (!parsed.ok || !isOwnedOrAccountLink(parsed.target)) return false;
      pendingTargetRef.current = parsed.target;
      stashPendingTarget(parsed.target);
      retryOwnedLink();
      return true;
    };
  }, [retryOwnedLink]);

  const signIn = useCallback(() => {
    void accountClient.startSignIn().catch((error) => {
      setWorkspaceNotice(error instanceof Error ? error.message : String(error));
    });
  }, [accountClient]);

  const workspaceContext = useMemo<WebWorkspaceContextValue | null>(() => {
    const adapter = federatedAdapter;
    if (!adapter) return null;
    return {
      account,
      snapshot: workspaceSnapshot,
      manager: sessionManager,
      adapter,
      connectingMachineKey,
      directoryLoading,
      notice: workspaceNotice,
      dismissNotice: () => setWorkspaceNotice(null),
      consumePendingProjectPath() {
        const target = pendingTargetRef.current ?? readPendingTarget();
        const toPath = targetPathRef.current;
        if (!target || !toPath) return null;
        if (!pendingTargetBelongsToActiveProject(target)) return null;
        clearPendingTarget();
        setOwnedLink(null);
        return toPath(target);
      },
      ownedLink,
      retryOwnedLink,
      dismissOwnedLink,
      signIn,
      async signOut() {
        const snapshot = await accountClient.signOut();
        setAccount(snapshot);
        for (const session of sessionManager.getSnapshot().sessions) {
          await sessionManager.park(session.targetId);
        }
        const visible = (await applyAccountPrivacy(snapshot)) ?? [];
        sessionManager.replaceEnvironments(visible);
        await installFederatedAdapter(snapshot);
      },
      retryDirectory,
      async connectAccountMachine(machine) {
        setConnectingMachineKey(machine.machineKey);
        try {
          const session = await sessionManager.connectAccountMachine(machine);
          await refreshVisibleEnvironments();
          captureWebPreConnectStep("machine_picked", accountRef.current.userId);
          return session.targetId;
        } finally {
          setConnectingMachineKey(null);
        }
      },
      async connectEnvironment(targetId) {
        await sessionManager.connectEnvironment(targetId);
        captureWebPreConnectStep("machine_picked", accountRef.current.userId);
      },
      // A person's pick from the workspace; the boot's own reconnect calls `connectMachineEntry` directly and is not counted.
      async connectMachineEntry(machine) {
        const targetId = await connectMachineEntry(machine);
        captureWebPreConnectStep("machine_picked", accountRef.current.userId);
        return targetId;
      },
      forgetMachineCatalog(machineKeys) {
        for (const machineKey of machineKeys) sessionManager.forgetCatalog(machineKey);
      },
      async renameMachine(machineKey, customName) {
        await accountClient.renameMachine(machineKey, customName);
        setAccount(accountClient.getSnapshot());
      },
      async removeAccountMachine(machineKey) {
        const entry = mergeWebMachines({
          accountMachines: accountRef.current.machines,
          snapshot: sessionManager.getSnapshot(),
          relayBaseUrls: accountClient.getRelayBaseUrls(),
        }).find((machine) => machine.accountMachine?.machineKey === machineKey) ?? null;
        let removalError: Error | null = null;
        try {
          await accountClient.removeMachine(machineKey);
        } catch (cause) {
          removalError = cause instanceof Error ? cause : new Error(String(cause));
          if (accountClient.getSnapshot().machines.some((machine) => machine.machineKey === machineKey)) {
            throw removalError;
          }
        }
        const snapshot = accountClient.getSnapshot();
        setAccount(snapshot);
        if (entry?.environment) {
          await adapter.forgetEnvironment(entry.environment.envId);
        }
        if (entry) {
          for (const catalogKey of webMachineCatalogKeys(entry)) {
            sessionManager.forgetCatalog(catalogKey);
          }
        }
        const visible = (await applyAccountPrivacy(snapshot)) ?? [];
        sessionManager.replaceEnvironments(visible);
        if (removalError) throw removalError;
      },
      // "Forget": the account hides it on every device (it stays signed in);
      // this browser drops its saved environment and catalogs for it, as
      // Remove does. One account call, no pin.
      async forgetAccountMachine(machineKey) {
        const entry = mergeWebMachines({
          accountMachines: accountRef.current.machines,
          snapshot: sessionManager.getSnapshot(),
          relayBaseUrls: accountClient.getRelayBaseUrls(),
        }).find((machine) => machine.accountMachine?.machineKey === machineKey) ?? null;
        await accountClient.forgetMachine(machineKey);
        const snapshot = accountClient.getSnapshot();
        setAccount(snapshot);
        if (entry?.environment) {
          await adapter.forgetEnvironment(entry.environment.envId);
        }
        if (entry) {
          for (const catalogKey of webMachineCatalogKeys(entry)) {
            sessionManager.forgetCatalog(catalogKey);
          }
        }
        const visible = (await applyAccountPrivacy(snapshot)) ?? [];
        sessionManager.replaceEnvironments(visible);
      },
      async showForgottenMachine(machineKey) {
        await accountClient.unforgetMachine(machineKey);
        setAccount(accountClient.getSnapshot());
      },
      forgottenMachines: account.forgotten ?? [],
      async forgetEnvironment(targetId) {
        await adapter.forgetEnvironment(targetId);
        await refreshVisibleEnvironments();
      },
    };
  }, [
    account,
    accountClient,
    // Not read here on purpose: consumers call imperative getters on `adapter`
    // (`getDisplayedTargetId`, `getActiveBinding`). The adapter object is stable
    // across tab switches, so without a revision in this dependency list the
    // context value would keep its identity and memoized consumers would go on
    // showing the previous tab. The full remount used to hide that.
    activeAdapterGeneration,
    applyAccountPrivacy,
    connectMachineEntry,
    connectingMachineKey,
    directoryLoading,
    clearPendingTarget,
    federatedAdapter,
    dismissOwnedLink,
    installFederatedAdapter,
    ownedLink,
    pendingTargetBelongsToActiveProject,
    refreshVisibleEnvironments,
    retryDirectory,
    retryOwnedLink,
    sessionManager,
    signIn,
    workspaceNotice,
    workspaceSnapshot,
  ]);

  switch (phase.kind) {
    case "signing-in":
      return <ProgressScreen title="Signing in…" message="Completing secure sign-in…" />;
    case "booting":
      return <ProgressScreen title={phase.title ?? `Starting ${BRAND.NAME}`} message={phase.message} done={phase.done} />;
    case "error":
      return (
        <ScreenShell title={`${BRAND.NAME} Web couldn't start`} subtitle={phase.message}>
          <button
            type="button"
            style={primaryButton({ height: 36 })}
            onClick={() => window.location.reload()}
          >
            Retry
          </button>
        </ScreenShell>
      );
    case "signed-out": {
      const SignIn = phase.SignIn;
      return <SignIn />;
    }
    case "ready": {
      if (!workspaceContext) {
        return <ProgressScreen title={`Starting ${BRAND.NAME}`} message="Preparing your workspace…" />;
      }
      const AppRoot = phase.AppRoot;
      return (
        <WebWorkspaceProvider value={workspaceContext}>
          <SentPromptHistoryContext.Provider value={sentPromptHistory}>
            <AppRoot key={workspaceGeneration} />
          </SentPromptHistoryContext.Provider>
        </WebWorkspaceProvider>
      );
    }
  }
}

/**
 * How long an owned link waits to learn whether its chat or lane still exists.
 * The check only decides between "open it" and "it is gone"; with no answer
 * the link opens anyway, so a project that is still starting on the computer
 * must not hold the page for the full request timeout (6 s before; a
 * project still starting there held "Finding the chat" for all of it).
 */
const OWNED_LINK_CHECK_MS = 3_000;

/** The check's answer, or null (could not say) when it takes too long. */
function answerWithin(check: Promise<boolean | null>): Promise<boolean | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      console.warn("[ade-web] the link's chat or lane check got no answer in time; opening the link anyway");
      resolve(null);
    }, OWNED_LINK_CHECK_MS);
    check.then(
      (answer) => {
        clearTimeout(timer);
        resolve(answer);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** "Connecting to Studio…" once it is over: "Connecting to Studio". */
function finishedStepText(message: string): string {
  return message.replace(/…$/, "");
}
