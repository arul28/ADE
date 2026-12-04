import type { AutoUpdateSnapshot, ProjectInfo } from "../../../shared/types";
import type { UpdateTrack } from "../../../shared/updateTrack";
import type { SyncMobileProjectSummary } from "../../../shared/types/sync";
import type { AdeSyncClient } from "../sync";
import { BrowserAccountClient, browserAccountIsSignedIn } from "../account/client";
import { createComposioAccountClient } from "../../../shared/composioAccountClient";
import type {
  ComposioApprovalDecision,
  ComposioApprovalStatus,
  ComposioProjectsScope,
  ComposioTierPolicy,
  ComposioWhereScope,
} from "../../../shared/composioConnections";
import { MAC_APP_IDS, type MacAppId, type MacAppStatus } from "../../../shared/types/macAppsIntegration";

function unsupportedMacAppStatus(id: MacAppId): MacAppStatus {
  return {
    id,
    supported: false,
    connected: false,
    readEnabled: false,
    writeMode: "off",
    deleteMode: "off",
    access: "unsupported",
  };
}
import { createAccountNamespace } from "./account";
import { createAccountSettingsNamespace } from "./accountSettings";
import { createWebClientUpdateGate } from "./clientUpdateGate";
import { createLaneShareGuestDirectory } from "../../../shared/laneShareGuestDirectory";
import { createAgentChatNamespace } from "./agentChat";
import { createArchiveNamespace } from "./archive";
import { createChatLaunchNamespace } from "./chatLaunch";
import { createDiagnosticsNamespace } from "./diagnostics";
import { createAnalyticsNamespace } from "./analytics";
import { createAttentionNamespace } from "./attention";
import { createAppNamespace, webKeepAwakeMethods, webUpdateMethods } from "./app";
import { createFilesNamespace } from "./files";
import { createGitNamespaces } from "./git";
import { createJiraNamespace } from "./jira";
import { CommandCaller } from "./infra/commandCaller";
import { EventBus } from "./infra/eventBus";
import { createInvalidationScheduler } from "./infra/invalidation";
import { ALL_INVALIDATION_DOMAINS, type InvalidationDomain } from "./infra/invalidation";
import { createLocalState } from "./infra/localState";
import { createProjectState } from "./infra/projectState";
import { withFallbackProxy } from "./infra/proxy";
import { TerminalRegistry } from "./infra/registries";
import { createLanesNamespace } from "./lanes";
import { createAppControlNamespace } from "./appControl";
import { createMacDesktopNamespace } from "./macDesktop";
import { createMachineStatsNamespace } from "./machineStats";
import { createMiscNamespaces } from "./misc";
import { createProjectNamespace } from "./project";
import { createPrsNamespace } from "./prs";
import { createPersonalChatsNamespace } from "./personalChats";
import { createWebBots } from "./bots";
import { createRemoteRuntimeNamespace } from "./remoteRuntime";
import { createSessionsPtyNamespaces } from "./sessionsPty";
import { createWebCloudAccessNamespace, createWebCloudNamespace, createWebCloudLaunchesNamespace } from "./cloud";
import { createWebProviderLoginsNamespace } from "./providerLogins";
import { createWebCloudPhoneNamespace } from "./cloudPhone";
import { createGithubAccountAppWebMethods } from "./githubStub";
import { createWebGithubDirectNamespace } from "../github/directAdapter";
import type { AdapterEvents, AdapterInfra } from "./types";
import { guardPreloadPassPinnedMembers } from "./preloadPassPins";
import { createSearchNamespace } from "./search";
import { BRAND } from "../../../shared/brand";

export type AdeWebAdapter = {
  ade: Window["ade"];
  bindProject(project: ProjectInfo | null, projectId?: string | null): void;
  replaceProject(project: ProjectInfo, projectId: string): void;
  dispose(): void;
};

const DOMAIN_EVENTS = {
  lanes: "lanesInvalidated",
  sessions: "sessionsInvalidated",
  chats: "chatsInvalidated",
  prs: "prsInvalidated",
  files: "filesInvalidated",
  github: "githubInvalidated",
  rebase: "rebaseInvalidated",
} as const satisfies Record<InvalidationDomain,
  | "lanesInvalidated"
  | "sessionsInvalidated"
  | "chatsInvalidated"
  | "prsInvalidated"
  | "filesInvalidated"
  | "githubInvalidated"
  | "rebaseInvalidated"
>;

export function createAdeWebAdapter(
  client: AdeSyncClient,
  initialCatalog?: SyncMobileProjectSummary[],
  providedAccountClient?: BrowserAccountClient,
): AdeWebAdapter {
  const disposers: Array<() => void> = [];
  const addDispose = (dispose: () => void) => disposers.push(dispose);
  const state = createProjectState(client);
  const events = new EventBus<AdapterEvents>();
  const localState = createLocalState(() => state.getProjectId());
  const commands = new CommandCaller(client, state);
  const terminalRegistry = new TerminalRegistry();
  const infra: AdapterInfra = {
    client,
    commands,
    state,
    events,
    localState,
    terminalRegistry,
    addDispose,
  };

  addDispose(state.dispose);
  if (initialCatalog) {
    state.updateCatalog(initialCatalog);
  } else {
    void client.getProjectCatalog().then((catalog) => state.updateCatalog(catalog.projects)).catch(() => undefined);
  }
  addDispose(
    createInvalidationScheduler(
      (listener) => client.onTablesChanged(listener),
      events as never
    )
  );
  addDispose(
    events.on("invalidation", (event) => {
      for (const domain of event.domains) {
        events.emit(DOMAIN_EVENTS[domain], event);
      }
    })
  );
  // A reconnect can land on another host on the same machine (its project host
  // taking over from the machine-wide one), whose answers no view has read:
  // a cloud machine's lanes stayed "No lanes yet" until a reload. Everything
  // is read again each time a restored connection is ready, never on the first.
  let lastReadiness: string = client.getStatus().readiness;
  let readyBefore = lastReadiness === "ready";
  addDispose(client.subscribe((status) => {
    if (status.readiness === lastReadiness) return;
    lastReadiness = status.readiness;
    if (status.readiness !== "ready") return;
    if (readyBefore) {
      events.emit("invalidation", {
        tables: [],
        domains: Object.keys(DOMAIN_EVENTS) as Array<keyof typeof DOMAIN_EVENTS>,
        at: new Date().toISOString(),
      });
    }
    readyBefore = true;
  }));

  // Pushed new-lane launch updates. Guarded: test doubles and older sync
  // clients may not expose the listener.
  if (typeof client.onChatLaunchEvent === "function") {
    addDispose(client.onChatLaunchEvent((event) => events.emit("chatLaunchEvent", event)));
  }

  const { sessions, pty, terminal } = createSessionsPtyNamespaces(infra);
  const { git, diff, conflicts } = createGitNamespaces(infra);
  const misc = createMiscNamespaces(infra);
  const accountClient = providedAccountClient ?? new BrowserAccountClient();
  const updateListeners = new Set<(snapshot: AutoUpdateSnapshot) => void>();
  const analytics = createAnalyticsNamespace(infra);
  const githubDirect = createWebGithubDirectNamespace(accountClient);
  const accountSettings = createAccountSettingsNamespace(infra, accountClient);

  const surface = {
    app: createAppNamespace(infra),
    account: createAccountNamespace(accountClient),
    accountSettings,
    attention: createAttentionNamespace(infra, accountClient),
    analytics,
    diagnostics: createDiagnosticsNamespace(analytics),
    project: createProjectNamespace(infra),
    remoteRuntime: createRemoteRuntimeNamespace(infra),
    machineStats: createMachineStatsNamespace(infra),
    lanes: createLanesNamespace(infra),
    archive: createArchiveNamespace(infra),
    sessions,
    agentChat: createAgentChatNamespace(infra),
    chatLaunch: createChatLaunchNamespace(infra),
    personalChats: createPersonalChatsNamespace(infra),
    // DAEX Scouts' registry from the relay. A call needs the scout's own
    // machine, which only the federated adapter can pick: it overrides `bots`.
    bots: createWebBots(
      { settings: accountSettings, signedIn: () => browserAccountIsSignedIn(accountClient.getSnapshot().state) },
      null,
    ).namespace,
    pty,
    terminal,
    diff,
    files: createFilesNamespace(infra),
    search: createSearchNamespace(infra),
    git,
    conflicts,
    prs: createPrsNamespace(infra),
    sync: misc.sync,
    keybindings: misc.keybindings,
    projectSecrets: misc.projectSecrets,
    ai: misc.ai,
    transcription: misc.transcription,
    modelPicker: misc.modelPicker,
    agentTools: misc.agentTools,
    cloudAgents: misc.cloudAgents,
    // Whether ADE Cloud is on comes from the account server itself: no computer needed.
    cloudAccess: createWebCloudAccessNamespace(infra, accountClient),
    // Settings › ADE Cloud and the machine lists read the account through the connected machine;
    // the plan and billing calls go to the account server with this browser's own sign-in.
    cloud: createWebCloudNamespace(infra, accountClient),
    // A chat on ADE Cloud from the account server itself, with no computer of the person's own.
    cloudLaunches: createWebCloudLaunchesNamespace(accountClient),
    adeCli: misc.adeCli,
    devTools: misc.devTools,
    onboarding: misc.onboarding,
    // The account's GitHub App sign-in asks the account directory with this
    // browser's own account session; no machine and no GitHub token.
    github: {
      ...misc.github,
      ...createGithubAccountAppWebMethods(
        (request) => accountClient.githubAppRequest(request),
        githubDirect.onGrantChanged,
      ),
    } as typeof misc.github,
    // Direct GitHub reads with the account's GitHub App sign-in, from this
    // browser to api.github.com; the token stays in memory (C10).
    githubDirect: githubDirect.namespace,
    jira: createJiraNamespace(infra),
    rebase: misc.rebase,
    history: misc.history,
    zoom: misc.zoom,
    layout: misc.layout,
    tilingTree: misc.tilingTree,
    workTools: misc.workTools,
    tests: misc.tests,
    projectConfig: misc.projectConfig,
    cto: misc.cto,
    computerUse: misc.computerUse,
    iosSimulator: misc.iosSimulator,
    // The same Android pane as the desktop, over `android.*` and the relay.
    androidEmulator: misc.androidEmulator,
    // Watch-only App Control: status and live frames from the host.
    appControl: createAppControlNamespace(infra) as unknown as Window["ade"]["appControl"],
    // Live, read-only Mac Desktop view. The Electron namespace carries the
    // desktop-only members; this surface implements the live-view cut.
    macDesktop: createMacDesktopNamespace(infra),
    // Music belongs to a physical desktop. Declared absent on purpose: the
    // fallback proxy otherwise hands back a truthy stand-in, so
    // `window.ade.music` checks would pass on web and offer a dead control.
    music: undefined,
    builtInBrowser: misc.builtInBrowser,
    // All 7 "This Mac" apps are macOS-desktop only; web reports unsupported cleanly.
    macApps: {
      listStatuses: async (): Promise<MacAppStatus[]> => MAC_APP_IDS.map(unsupportedMacAppStatus),
      getStatus: async (id: MacAppId): Promise<MacAppStatus> => unsupportedMacAppStatus(id),
      setSettings: async (id: MacAppId): Promise<MacAppStatus> => unsupportedMacAppStatus(id),
    },
    // Account-wide Composio connections work straight from the browser with no computer awake!
    composioApps: (() => {
      const composioClient = createComposioAccountClient({
        getBaseUrl: () => accountClient.getDirectoryBaseUrl(),
        getAccessToken: async () => await accountClient.getAccessToken().catch(() => null),
      });
      return {
        catalog: (query?: string) => composioClient.listCatalog(query),
        list: (sync?: boolean) => composioClient.listConnections(sync === true),
        connect: async (args: {
          toolkitSlug: string;
          appName?: string;
          label?: string;
          where?: ComposioWhereScope;
          projects?: ComposioProjectsScope;
          permissions?: Partial<ComposioTierPolicy>;
          openBrowser?: boolean;
        }) => {
          const started = await composioClient.startConnect({
            toolkitSlug: args.toolkitSlug,
            appName: args.appName,
            label: args.label,
            ...(args.where ? { where: args.where } : {}),
            ...(args.projects ? { projects: args.projects } : {}),
            ...(args.permissions ? { permissions: args.permissions } : {}),
            returnUrl: typeof window !== "undefined" ? window.location.href : undefined,
          });
          if (args.openBrowser !== false && started.redirectUrl && typeof window !== "undefined") {
            window.open(started.redirectUrl, "_blank", "noopener,noreferrer");
          }
          return started;
        },
        update: async (args: {
          connectionId: string;
          label?: string;
          where?: ComposioWhereScope;
          projects?: ComposioProjectsScope;
          permissions?: Partial<ComposioTierPolicy>;
          allowedActions?: string[];
        }) => ({
          connection: await composioClient.updateConnection(args.connectionId, args),
        }),
        disconnect: async (connectionId: string) => {
          await composioClient.disconnect(connectionId);
          return { ok: true as const, connectionId };
        },
        getChatPolicy: async (chatSessionId: string) => ({
          policy: await composioClient.getChatPolicy(chatSessionId),
        }),
        setChatPolicy: async (args: {
          chatSessionId: string;
          disabledConnections?: string[];
          disabledToolkits?: string[];
          tierOverrides?: Record<string, Partial<ComposioTierPolicy>>;
        }) => ({
          policy: await composioClient.setChatPolicy(args.chatSessionId, args),
        }),
        listApprovals: async (args?: {
          chatSessionId?: string;
          subjectId?: string;
          status?: ComposioApprovalStatus;
        }) => ({
          approvals: await composioClient.listApprovals(args),
        }),
        resolveApproval: async (
          requestId: string,
          decision: ComposioApprovalDecision,
        ) => ({
          approval: await composioClient.resolveApproval(requestId, decision),
        }),
      };
    })(),
    usage: misc.usage,
    providerInstances: misc.providerInstances,
    // The account's sign-ins (Settings › Providers, the ADE Cloud page), through the connected machine.
    providerLogins: createWebProviderLoginsNamespace(infra),
    // The ADE Cloud iPhone through the connected machine. `cloudPhoneView` stays
    // absent: the pane shows NoMac's flat view in an iframe on the web.
    cloudPhone: createWebCloudPhoneNamespace(infra),
    automations: misc.automations,
    updateCheckForUpdates: async () => undefined,
    // The web app has no install of its own to move between tracks.
    updateCheckTrackSwitch: async (target: UpdateTrack) => ({
      allowed: false as const,
      target,
      reason: `Switch update tracks in the ${BRAND.NAME} desktop app on that computer.`,
    }),
    updateSwitchTrack: async (target: UpdateTrack) => ({
      ok: false as const,
      target,
      reason: `Switch update tracks in the ${BRAND.NAME} desktop app on that computer.`,
    }),
    // The owner shares a lane from the desktop app on the account; the web
    // client has no runtime action channel for the owner's lane_share verbs.
    laneShare: {
      list: async () => { throw new Error(`lane_share_desktop_only: Share lanes from the ${BRAND.NAME} desktop app.`); },
      create: async () => { throw new Error(`lane_share_desktop_only: Share lanes from the ${BRAND.NAME} desktop app.`); },
      updateRights: async () => { throw new Error(`lane_share_desktop_only: Share lanes from the ${BRAND.NAME} desktop app.`); },
      revoke: async () => { throw new Error(`lane_share_desktop_only: Share lanes from the ${BRAND.NAME} desktop app.`); },
      resendInvite: async () => { throw new Error(`lane_share_desktop_only: Share lanes from the ${BRAND.NAME} desktop app.`); },
      listReceived: async () => { throw new Error(`lane_share_desktop_only: Share lanes from the ${BRAND.NAME} desktop app.`); },
      leave: async () => { throw new Error(`lane_share_desktop_only: Share lanes from the ${BRAND.NAME} desktop app.`); },
      // A move lands work through a machine's own runtime; the web client has no such channel.
      move: async () => { throw new Error(`lane_share_desktop_only: Move chats from the ${BRAND.NAME} desktop app.`); },
      onEvent: () => () => {},
    },
    // The guest's side of lane sharing needs no machine: this browser's own
    // account session asks the account directory (the token goes nowhere
    // else). The shared lane is reached by the guest connection with a ticket.
    laneShareGuest: createLaneShareGuestDirectory({
      send: (request) => accountClient.laneShareRequest(request),
      trustedRelayBaseUrls: () => accountClient.getRelayBaseUrls(),
    }),
    // ADE MCP belongs to a physical machine; the manifest hides it on web.
    remoteMcpCall: async () => {
      throw new Error(`Manage ${BRAND.NAME} MCP on the computer itself.`);
    },
    keepAwakeGet: webKeepAwakeMethods.keepAwakeGet,
    keepAwakeSetLevel: webKeepAwakeMethods.keepAwakeSetLevel,
    keepAwakeFixSystemSleep: webKeepAwakeMethods.keepAwakeFixSystemSleep,
    // This tab installs nothing; the newest build on each track is only for
    // "Update & restart" on the account's other machines (`machineUpdates.ts`).
    // The last read answers at once and a fresh one arrives as an update
    // event, so no Settings page waits on the account directory.
    updateGetState: async () => {
      const known = accountClient.peekLatestReleases();
      void accountClient.readLatestReleases().then(async (latest) => {
        if (latest.stable === known.stable && latest.beta === known.beta) return;
        const next = { ...await webUpdateMethods.updateGetState(), latestByTrack: latest };
        for (const listener of updateListeners) listener(next);
      });
      return { ...await webUpdateMethods.updateGetState(), latestByTrack: known };
    },
    updateGetPreferences: webUpdateMethods.updateGetPreferences,
    updateSetPreferences: webUpdateMethods.updateSetPreferences,
    updateGetInstallImpact: webUpdateMethods.updateGetInstallImpact,
    updateQuitAndInstall: webUpdateMethods.updateQuitAndInstall,
    updateCancelAutoApply: webUpdateMethods.updateCancelAutoApply,
    updateDismissInstalledNotice: async () => undefined,
    updateRelaunchApp: async () => false,
    // Never blocks this tab; read for other machines' "runs an old ADE" panels.
    clientUpdateGate: createWebClientUpdateGate(accountClient),
    onUpdateEvent: (listener: (snapshot: AutoUpdateSnapshot) => void) => {
      updateListeners.add(listener);
      return () => {
        updateListeners.delete(listener);
      };
    },
    perf: {
      getConfig: async () => ({
        active: false,
        runId: null,
        scenario: null,
        initialRoute: null,
        projectRoot: state.getProject()?.rootPath ?? null,
        allowClaude: false,
        modelOverride: null,
      }),
      recordEvent: async () => ({ ok: true }),
      scenarioComplete: async () => ({ ok: true }),
      finalize: async () => ({ ok: true }),
    },
  };

  // A member that took a pin in the desktop preload pass refuses a pin this
  // adapter cannot serve, as the members built with a pin already do.
  guardPreloadPassPinnedMembers(surface as unknown as Record<string, unknown>, infra);

  return {
    ade: withFallbackProxy(surface as unknown as Window["ade"]),
    bindProject(project: ProjectInfo | null, projectId?: string | null): void {
      state.bindProject(project, projectId);
      events.emit("projectChanged", project);
      events.emit("projectBindingChanged", null);
    },
    replaceProject(project: ProjectInfo, projectId: string): void {
      events.emit("projectBoundary", { projectId });
      terminalRegistry.clear();
      state.bindProject(project, projectId);
      commands.invalidateCache();
      events.emit("projectChanged", project);
      events.emit("projectBindingChanged", null);
      events.emit("invalidation", {
        tables: [],
        domains: [...ALL_INVALIDATION_DOMAINS],
        at: new Date().toISOString(),
      });
    },
    dispose(): void {
      for (const dispose of disposers.splice(0)) dispose();
      events.clear();
    },
  };
}
