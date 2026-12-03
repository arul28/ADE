import type { AdeAccountMachine } from "../../../shared/types/account";
import type {
  RemoteRuntimeConnectionSnapshot,
  RemoteRuntimeConnectionStatus,
  RemoteRuntimeProjectRecord,
  RemoteRuntimeTarget,
} from "../../../shared/types";
import type { SyncMobileProjectSummary } from "../../../shared/types/sync";
import type { BrowserAccountClient } from "../account/client";
import { isMachineSlotHeld, machineSlotLastHeldAt } from "../../lib/machineSlotHolds";
import { machineCatalogKey } from "./machineIdentity";
import {
  AdeSyncClient,
  bindProjectHostRecoveryClient,
  type AdeSyncClientStatus,
  type WebClientEnvironmentRecord,
  type WebClientMachineCatalogRecord,
  type WebRelayAccess,
} from "../sync";
import { BRAND } from "../../../shared/brand";

/**
 * Live machine connections one browser tab holds at once (decision 10 of the
 * account-projects plan). A ninth machine parks the least recently used one.
 * An idle relay connection costs nothing; an active one is cheap.
 */
export const WEB_MACHINE_SESSION_LIMIT = 8;

/**
 * The slice of `WebClientEnvStore` this manager needs to keep recents paintable
 * across reloads. Injected so a manager without browser storage (tests, a
 * hardened browser) simply runs without the cache.
 */
export type WebMachineCatalogStore = {
  listMachineCatalogs(): Promise<WebClientMachineCatalogRecord[]>;
  saveMachineCatalog(record: WebClientMachineCatalogRecord): Promise<void>;
  removeMachineCatalog(machineKey: string): Promise<void>;
  getLastActiveMachineKey(): Promise<string | null>;
  setLastActiveMachineKey(machineKey: string | null): Promise<void>;
};


export type WebMachineSessionState =
  | "live"
  | "reconnecting"
  | "parked"
  | "offline";

export type WebMachineSessionSnapshot = {
  targetId: string;
  environment: WebClientEnvironmentRecord;
  status: AdeSyncClientStatus;
  state: WebMachineSessionState;
  projects: SyncMobileProjectSummary[];
  lastUsedAt: number;
  activeProjectId: string | null;
  error: string | null;
};

export type WebMachineWorkspaceSnapshot = {
  sessions: WebMachineSessionSnapshot[];
  environments: WebClientEnvironmentRecord[];
  activeTargetId: string | null;
  /** Last-seen project catalogs, keyed by `machineCatalogKey`. */
  catalogs: WebClientMachineCatalogRecord[];
  /** Machine this browser was last working on, restored from storage at boot. */
  lastActiveMachineKey: string | null;
  updatedAt: number;
};

export type WebMachineEnvironmentInvalidation = {
  targetId: string;
  reason: "auth_failed";
};

type SessionRecord = {
  targetId: string;
  environment: WebClientEnvironmentRecord;
  client: AdeSyncClient | null;
  lastStatus: AdeSyncClientStatus;
  projects: SyncMobileProjectSummary[];
  lastUsedAt: number;
  parked: boolean;
  /** When this session's last connection ended in this page; null while connected or never connected. */
  disconnectedAt: number | null;
  disposers: Array<() => void>;
};

/**
 * Saved machines the person disconnected in this browser (by `envId`), with
 * when they pressed Disconnect. A background connect leaves them alone until
 * the person connects them again, across reloads too. Per browser, like the
 * saved machines themselves.
 */
const USER_DISCONNECTED_STORAGE_KEY = "ade.web.userDisconnectedMachines.v1";

/** `envId` → when the person pressed Disconnect (null: stored before the time was kept). */
function readUserDisconnected(): Map<string, number | null> {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage?.getItem(USER_DISCONNECTED_STORAGE_KEY) ?? "[]");
    // Older pages stored a bare list of ids.
    if (Array.isArray(parsed)) {
      return new Map(parsed.filter((entry): entry is string => typeof entry === "string").map((id) => [id, null]));
    }
    if (parsed && typeof parsed === "object") {
      return new Map(Object.entries(parsed as Record<string, unknown>).map(([id, at]) => [
        id,
        typeof at === "number" && Number.isFinite(at) ? at : null,
      ]));
    }
    return new Map();
  } catch {
    return new Map();
  }
}

function writeUserDisconnected(entries: ReadonlyMap<string, number | null>): void {
  try {
    globalThis.localStorage?.setItem(USER_DISCONNECTED_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Storage blocked or full: the choice holds until this page reloads.
  }
}

/**
 * How a connect behaves.
 * - `activate` false: connect without moving the machine on screen.
 * - `background` true: nobody asked for this machine (a repository tab
 *   opened and every computer with a copy joins it). It never parks another
 *   machine to make room, and it skips a machine the person disconnected.
 */
export type WebMachineConnectOptions = { activate?: boolean; background?: boolean };

/** A connect in flight, and whether nobody asked for it (it may be skipped). */
type ConnectFlight = { promise: Promise<WebMachineSessionSnapshot>; background: boolean };

/** Runs `next` now, or after `flight` ends (whatever its answer was). */
function afterFlight<T>(flight: ConnectFlight | undefined, next: () => Promise<T>): Promise<T> {
  return flight ? flight.promise.then(next, next) : next();
}

/** A background connect that did not run, and why. Not a failure of the machine. */
export class WebMachineConnectSkipped extends Error {
  constructor(readonly reason: "user_disconnected" | "no_room") {
    super(reason === "user_disconnected"
      ? "You disconnected this computer. Connect it again to see its work here."
      : `This browser already holds ${WEB_MACHINE_SESSION_LIMIT} computer connections.`);
    this.name = "WebMachineConnectSkipped";
  }
}

function connectionState(
  session: SessionRecord,
): WebMachineSessionState {
  if (session.parked) return "parked";
  // A session without a client is not dialing. Its last status may still say
  // "reconnecting" from the connect that failed, but nothing retries it until
  // a connect runs again (and a background one waits for a free slot).
  if (!session.client) return "offline";
  const state = session.client.getStatus().state;
  if (state === "connected") return "live";
  if (state === "connecting" || state === "reconnecting" || state === "restoring") {
    return "reconnecting";
  }
  return "offline";
}

function remoteTarget(
  environment: WebClientEnvironmentRecord,
  userDisconnectedAt: number | null | undefined,
): RemoteRuntimeTarget {
  return {
    id: environment.envId,
    name: environment.machineName,
    hostname:
      environment.hostIdentity?.name
      ?? environment.addressCandidates[0]?.host
      ?? environment.machineName,
    transport: "paired",
    pairedMachine: environment.hostDeviceId
      ? {
          hostIdentity: environment.hostDeviceId,
          machineKey: null,
        }
      : null,
    accountOwnerUserId: environment.accountOwnerUserId ?? null,
    sshUser: null,
    port: environment.port || null,
    sshKeyPath: null,
    routes: [],
    lastSeenArch: null,
    runtimeBinaryVersion: null,
    lastConnectedAt: environment.lastConnectedAt
      ? Date.parse(environment.lastConnectedAt)
      : null,
    // A repository tab connects every computer with a copy on its own, except
    // one the person disconnected here. Unknown when the time of an older
    // Disconnect was not kept, so the row does not invent a reason.
    autoConnect: userDisconnectedAt === undefined ? true : userDisconnectedAt === null ? undefined : false,
    ...(userDisconnectedAt != null ? { manuallyDisconnectedAt: userDisconnectedAt } : {}),
  };
}

function remoteProject(project: SyncMobileProjectSummary): RemoteRuntimeProjectRecord {
  const gitOriginUrl = project.repoOwner && project.repoName
    ? `https://github.com/${project.repoOwner}/${project.repoName}`
    : null;
  return {
    projectId: project.id,
    rootPath: project.rootPath ?? `remote:${project.id}`,
    displayName: project.displayName,
    addedAt: 0,
    lastOpenedAt: project.lastOpenedAt ? Date.parse(project.lastOpenedAt) || 0 : 0,
    gitOriginUrl,
    catalogVisibility: "recent",
    registrationSource: "runtime-auto",
    icon: project.iconDataUrl
      ? { dataUrl: project.iconDataUrl, sourcePath: null, mimeType: null }
      : null,
    // The account project joins copies on every client, origin or not: a
    // repository that is not on GitHub has no origin here, and without the
    // account id the web could not tell that two machines hold one project.
    ...(project.accountProjectId ? { accountProjectId: project.accountProjectId } : {}),
    ...(typeof project.githubRepoId === "number" ? { githubRepoId: project.githubRepoId } : {}),
    ...(project.isMain ? { isMain: true } : {}),
    ...(project.holdsCto ? { holdsCto: true } : {}),
  };
}

export class WebMachineSessionManager {
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly userDisconnected = readUserDisconnected();
  /** Clients taken by account pairings that are not sessions yet. */
  private pairingClients = 0;
  private readonly environments = new Map<string, WebClientEnvironmentRecord>();
  private readonly listeners = new Set<(snapshot: WebMachineWorkspaceSnapshot) => void>();
  private readonly accountProjectsListeners = new Set<() => void>();
  private readonly invalidationListeners = new Set<(
    invalidation: WebMachineEnvironmentInvalidation,
  ) => void | Promise<void>>();
  private activeTargetId: string | null = null;
  private protectedTargetId: string | null = null;
  private relayAccess: WebRelayAccess = { kind: "signed_out" };
  private updatedAt = Date.now();
  private readonly allClients = new Set<AdeSyncClient>();
  private readonly availableClients: AdeSyncClient[] = [];
  private readonly authCleanupInFlight = new Set<string>();
  private readonly environmentConnects = new Map<string, ConnectFlight>();
  private readonly accountMachineConnects = new Map<string, ConnectFlight>();
  private admissionTail: Promise<void> = Promise.resolve();
  private readonly catalogs = new Map<string, WebClientMachineCatalogRecord>();
  private catalogStore: WebMachineCatalogStore | null = null;
  private catalogOwnerUserId: string | null = null;
  private lastActiveMachineKey: string | null = null;

  constructor(
    private readonly primaryClient: AdeSyncClient,
    private readonly accountClient: BrowserAccountClient,
    private readonly clientFactory: () => AdeSyncClient = () => new AdeSyncClient(),
    catalogStore: WebMachineCatalogStore | null = null,
  ) {
    this.allClients.add(primaryClient);
    this.availableClients.push(primaryClient);
    this.catalogStore = catalogStore;
  }

  /**
   * Load the persisted catalogs so recents can paint before the first dial.
   * Storage failures leave the manager running without the cache.
   */
  async hydrateCatalogs(ownerUserId: string | null): Promise<void> {
    this.catalogOwnerUserId = ownerUserId?.trim() || null;
    const store = this.catalogStore;
    if (!store) return;
    try {
      const [records, lastActiveMachineKey] = await Promise.all([
        store.listMachineCatalogs(),
        store.getLastActiveMachineKey(),
      ]);
      this.catalogs.clear();
      for (const record of records) this.catalogs.set(record.machineKey, record);
      this.lastActiveMachineKey = lastActiveMachineKey;
      this.emit();
    } catch {
      // A blocked or absent IndexedDB only costs the instant-paint optimization.
    }
  }

  listCatalogs(): WebClientMachineCatalogRecord[] {
    return [...this.catalogs.values()].sort((left, right) => right.savedAt - left.savedAt);
  }

  getLastActiveMachineKey(): string | null {
    return this.lastActiveMachineKey;
  }

  /** Remember which machine to auto-dial on the next load. */
  markMachineActive(targetId: string): void {
    const environment = this.environments.get(targetId) ?? this.sessions.get(targetId)?.environment;
    if (!environment) return;
    const key = machineCatalogKey(environment);
    if (this.lastActiveMachineKey === key) return;
    this.lastActiveMachineKey = key;
    void this.catalogStore?.setLastActiveMachineKey(key).catch(() => undefined);
    this.emit();
  }

  private rememberCatalog(session: SessionRecord): void {
    if (session.projects.length === 0) return;
    const record: WebClientMachineCatalogRecord = {
      machineKey: machineCatalogKey(session.environment),
      machineName: session.environment.machineName,
      hostDeviceId: session.environment.hostDeviceId || null,
      envId: session.environment.envId,
      ownerUserId: this.catalogOwnerUserId,
      projects: session.projects.slice(),
      savedAt: Date.now(),
    };
    this.catalogs.set(record.machineKey, record);
    void this.catalogStore?.saveMachineCatalog(record).catch(() => undefined);
  }

  setRelayAccess(relayAccess: WebRelayAccess): void {
    this.relayAccess = relayAccess;
  }

  getRelayAccess(): WebRelayAccess {
    return this.relayAccess;
  }

  async refreshEnvironments(): Promise<WebClientEnvironmentRecord[]> {
    return await this.primaryClient.listEnvironments();
  }

  replaceEnvironments(environments: WebClientEnvironmentRecord[]): void {
    this.environments.clear();
    for (const environment of environments) {
      this.environments.set(environment.envId, environment);
      const existing = this.sessions.get(environment.envId);
      if (existing) existing.environment = environment;
    }
    for (const targetId of [...this.sessions.keys()]) {
      if (!this.environments.has(targetId)) this.disposeSession(targetId);
    }
    this.emit();
  }

  listEnvironments(): WebClientEnvironmentRecord[] {
    return [...this.environments.values()];
  }

  getSession(targetId: string): WebMachineSessionSnapshot | null {
    const session = this.sessions.get(targetId);
    return session ? this.snapshotSession(session) : null;
  }

  getClient(targetId: string): AdeSyncClient | null {
    return this.sessions.get(targetId)?.client ?? null;
  }

  getCatalog(targetId: string): SyncMobileProjectSummary[] {
    return this.sessions.get(targetId)?.projects.slice() ?? [];
  }

  getActiveTargetId(): string | null {
    return this.activeTargetId;
  }

  setProtectedTargetId(targetId: string | null): void {
    this.protectedTargetId = targetId;
  }

  subscribe(listener: (snapshot: WebMachineWorkspaceSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => this.listeners.delete(listener);
  }

  /** Any connected machine read a changed account project list: the account's list is worth a read. */
  subscribeAccountProjectsChanged(listener: () => void): () => void {
    this.accountProjectsListeners.add(listener);
    return () => this.accountProjectsListeners.delete(listener);
  }

  subscribeEnvironmentInvalidation(
    listener: (invalidation: WebMachineEnvironmentInvalidation) => void | Promise<void>,
  ): () => void {
    this.invalidationListeners.add(listener);
    return () => this.invalidationListeners.delete(listener);
  }

  getSnapshot(): WebMachineWorkspaceSnapshot {
    return {
      sessions: [...this.sessions.values()]
        .map((session) => this.snapshotSession(session))
        .sort((a, b) => b.lastUsedAt - a.lastUsedAt),
      environments: this.listEnvironments(),
      activeTargetId: this.activeTargetId,
      catalogs: this.listCatalogs(),
      lastActiveMachineKey: this.lastActiveMachineKey,
      updatedAt: this.updatedAt,
    };
  }

  getConnectionSnapshot(
    extraProjectsByTarget: ReadonlyMap<string, RemoteRuntimeProjectRecord[]> = new Map(),
  ): RemoteRuntimeConnectionSnapshot {
    const hasRoom = this.hasRoom();
    const connections: RemoteRuntimeConnectionStatus[] = this.listEnvironments().map((environment) => {
      const session = this.sessions.get(environment.envId);
      const state = session ? connectionState(session) : "offline";
      // The status of a session that has no client is from a connection that
      // ended: its route and error ("Retrying…") are not true any more.
      const status = session?.client?.getStatus() ?? null;
      const userDisconnected = this.userDisconnected.has(environment.envId);
      const projects = session?.projects.map(remoteProject)
        ?? extraProjectsByTarget.get(environment.envId)
        ?? [];
      return {
        target: remoteTarget(environment, this.userDisconnected.get(environment.envId)),
        state:
          state === "live"
            ? "connected"
            : state === "reconnecting"
              ? "connecting"
              : state === "parked"
                ? "parked"
                : "idle",
        arch: null,
        // What the machine's brain said in its hello: "Update & restart"
        // compares it with the newest build on its track.
        version: state === "live" ? session?.client?.getBrainAppVersion() ?? null : null,
        // The install the machine announced, kept through the restart it causes.
        hostUpdating: session?.client?.getHostUpdating() ?? null,
        route: status?.endpoint
          ? {
              kind: status.endpoint.startsWith("wss://") ? "relay" : "lan",
              endpoint: status.endpoint,
            }
          : undefined,
        capabilities: {
          projects: true,
          machineProjects: {},
          // An older brain does not offer the command; its Update stays hidden.
          // Read from the last hello, so a reconnect does not flip it.
          ...(session?.client && session.client.getCommandDescriptors().length > 0
            ? { remoteUpdate: session.client.getCommandDescriptors().some((entry) => entry.action === "machine.updateAndRestart") }
            : {}),
        },
        projects,
        lastError: status?.error ?? null,
        lastAttemptedAt: session?.lastUsedAt ?? null,
        connectedAt: state === "live" ? session?.lastUsedAt ?? null : null,
        // Same word as the desktop: the person disconnected it, so nothing
        // connects it again on its own.
        reconnectBlocked: userDisconnected ? "disconnected" : null,
        disconnectedAt: session?.disconnectedAt ?? null,
        // Not connected only because this tab holds its limit of connections:
        // the computer may well be online, and it connects when a slot frees.
        waitingForSlot: (state === "offline" || state === "parked") && !userDisconnected && !hasRoom,
      };
    });
    return {
      connections,
      connectedCount: connections.filter((entry) => entry.state === "connected").length,
      updatedAt: this.updatedAt,
    };
  }

  /**
   * Connect a saved machine. By default it becomes the active machine (the
   * one on screen). `activate: false` is for a call pinned to a machine that is
   * not on screen: it connects without moving the active machine, so the
   * project-host recovery stays on the machine the user sees.
   */
  async connectEnvironment(
    targetId: string,
    options: WebMachineConnectOptions = {},
  ): Promise<WebMachineSessionSnapshot> {
    // The person's connect clears their earlier Disconnect at the click.
    if (options.background !== true) this.acceptUserConnect(targetId);
    return await this.connectAcceptedEnvironment(targetId, options);
  }

  /**
   * `connectEnvironment` after the click's Disconnect was cleared: a mark now is
   * a newer Disconnect, and it stops this connect too.
   */
  private async connectAcceptedEnvironment(
    targetId: string,
    options: WebMachineConnectOptions,
  ): Promise<WebMachineSessionSnapshot> {
    const activate = options.activate !== false && options.background !== true;
    const background = options.background === true;
    if (background && this.userDisconnected.has(targetId)) {
      throw new WebMachineConnectSkipped("user_disconnected");
    }
    const inFlight = this.environmentConnects.get(targetId);
    if (inFlight && !(inFlight.background && !background)) {
      const snapshot = await inFlight.promise;
      // The connect in flight may be a background one; this caller wants it on screen.
      if (activate) this.activateSession(targetId);
      return snapshot;
    }
    // A connect someone asked for never takes a background flight's answer
    // (that one may be skipped for room): it runs its own once that one ends.
    // It is registered before the wait, so a second request joins it instead
    // of dialing the same client again (a second dial cancels the first).
    const connecting = afterFlight(inFlight, () => this.connectEnvironmentInternal(targetId, activate, background));
    this.environmentConnects.set(targetId, { promise: connecting, background });
    try {
      return await connecting;
    } finally {
      if (this.environmentConnects.get(targetId)?.promise === connecting) {
        this.environmentConnects.delete(targetId);
      }
    }
  }

  private activateSession(targetId: string): void {
    if (this.activeTargetId === targetId || !this.sessions.get(targetId)?.client) return;
    this.activeTargetId = targetId;
    this.bindRecoveryToActiveSession();
    this.markMachineActive(targetId);
    this.emit();
  }

  private async connectEnvironmentInternal(
    targetId: string,
    activate: boolean,
    background = false,
  ): Promise<WebMachineSessionSnapshot> {
    const environment = this.environments.get(targetId);
    if (!environment) throw new Error("That machine is no longer saved in this browser.");
    const session = await this.withAdmission(async () => {
      const existing = this.sessions.get(targetId);
      if (existing && connectionState(existing) === "live") {
        existing.parked = false;
        this.touch(existing);
        if (activate) {
          this.activeTargetId = targetId;
          this.bindRecoveryToActiveSession();
        }
        this.emit();
        return existing;
      }
      // The person may have pressed Disconnect while this waited for its turn.
      // A connect someone asked for cleared the mark when it started, so a
      // mark now is a newer Disconnect, and it wins over that connect too.
      if (this.userDisconnected.has(targetId)) throw new WebMachineConnectSkipped("user_disconnected");
      if (background && !existing?.client && !this.hasRoom()) throw new WebMachineConnectSkipped("no_room");
      // A session that still holds its client needs no room.
      if (!existing?.client) await this.makeRoom(targetId);
      const admitted = existing ?? this.createSession(environment);
      if (!admitted.client) this.attachClient(admitted, this.takeClient());
      admitted.parked = false;
      this.touch(admitted);
      if (activate) {
        this.activeTargetId = targetId;
        this.bindRecoveryToActiveSession();
      }
      this.emit();
      return admitted;
    });
    if (connectionState(session) === "live") return this.snapshotSession(session);
    const sessionClient = session.client;
    if (!sessionClient) throw new Error("No browser machine session is available.");
    try {
      await sessionClient.connect(environment.envId, this.relayAccess);
      session.projects = (await sessionClient.getProjectCatalog()).projects;
      session.lastStatus = sessionClient.getStatus();
      this.rememberCatalog(session);
      if (activate) this.markMachineActive(targetId);
    } catch (error) {
      session.lastStatus = sessionClient.getStatus();
      this.releaseClient(session);
      session.parked = false;
      if (this.activeTargetId === targetId) this.activeTargetId = null;
      this.bindRecoveryToActiveSession();
      this.emit();
      throw error;
    }
    this.touch(session);
    this.emit();
    return this.snapshotSession(session);
  }

  async connectAccountMachine(
    machine: AdeAccountMachine,
    options: WebMachineConnectOptions = {},
  ): Promise<WebMachineSessionSnapshot> {
    const background = options.background === true;
    // At the click, as in `connectEnvironment`: a Disconnect pressed while this
    // waits behind a background connect is newer, and it wins.
    const savedEnvironment = background ? null : this.findAccountMachineEnvironment(machine);
    if (savedEnvironment) this.acceptUserConnect(savedEnvironment.envId);
    const inFlight = this.accountMachineConnects.get(machine.machineKey);
    if (inFlight && !(inFlight.background && !background)) {
      const snapshot = await inFlight.promise;
      // The connect in flight may be a background one; this caller wants it on screen.
      if (options.activate !== false && !background) this.activateSession(snapshot.targetId);
      return snapshot;
    }
    // As in `connectEnvironment`: a person's connect runs its own after a
    // background flight, registered before the wait so later requests join it.
    const connecting = afterFlight(inFlight, () => this.connectAccountMachineInternal(machine, options));
    this.accountMachineConnects.set(machine.machineKey, { promise: connecting, background });
    try {
      return await connecting;
    } finally {
      if (this.accountMachineConnects.get(machine.machineKey)?.promise === connecting) {
        this.accountMachineConnects.delete(machine.machineKey);
      }
    }
  }

  private async connectAccountMachineInternal(
    machine: AdeAccountMachine,
    options: WebMachineConnectOptions,
  ): Promise<WebMachineSessionSnapshot> {
    const background = options.background === true;
    const activate = options.activate !== false && !background;
    const existingEnvironment = this.findAccountMachineEnvironment(machine);
    if (existingEnvironment) return await this.connectAcceptedEnvironment(existingEnvironment.envId, options);

    const client = await this.withAdmission(async () => {
      if (background && !this.hasRoom()) throw new WebMachineConnectSkipped("no_room");
      await this.makeRoom(null);
      const taken = this.takeClient();
      // A pairing someone asked for is a foreground action: its hello is the
      // machine the user is waiting on, and it arrives before this session
      // exists to activate. A background pairing leaves the screen's machine
      // armed.
      if (activate) bindProjectHostRecoveryClient(taken);
      // Held for this pairing until it becomes a session or fails, so a second
      // pairing meanwhile sees no room instead of failing to take a client.
      this.pairingClients += 1;
      return taken;
    });
    let reserved = true;
    const releaseReservation = () => {
      if (!reserved) return;
      reserved = false;
      this.pairingClients -= 1;
    };
    let pairedSession: SessionRecord | null = null;
    try {
      const accessToken = await this.accountClient.getAccessToken();
      const accountSessionLease = this.accountClient.captureSessionLease();
      if (!accountSessionLease) throw new Error("Sign in again to connect this machine.");
      const environment = await client.pairWithAccountMachine({
        machine,
        accessToken,
        accountSessionLease,
        isAccountSessionLeaseCurrent: (lease) => this.accountClient.isSessionLeaseCurrent(lease),
        deviceName: `${BRAND.NAME} Web on ${window.location.hostname || "browser"}`,
        relayBaseUrls: this.accountClient.getRelayBaseUrls(),
        getRelayAccountToken: () => this.accountClient.getAccessToken(),
      });
      this.environments.set(environment.envId, environment);
      const session = this.createSession(environment, client);
      releaseReservation();
      pairedSession = session;
      session.projects = (await client.getProjectCatalog()).projects;
      session.lastStatus = client.getStatus();
      if (activate) this.activeTargetId = environment.envId;
      this.bindRecoveryToActiveSession();
      this.rememberCatalog(session);
      if (activate) this.markMachineActive(environment.envId);
      this.touch(session);
      this.emit();
      return this.snapshotSession(session);
    } catch (error) {
      if (pairedSession) {
        pairedSession.lastStatus = client.getStatus();
        this.releaseClient(pairedSession);
        pairedSession.parked = false;
        this.emit();
      } else {
        this.releaseUnusedClient(client);
      }
      this.bindRecoveryToActiveSession();
      throw error;
    } finally {
      releaseReservation();
    }
  }

  async openProject(
    targetId: string,
    projectId: string,
  ): Promise<{ session: WebMachineSessionSnapshot; project: SyncMobileProjectSummary }> {
    let session = await this.connectEnvironment(targetId);
    let project = session.projects.find((entry) => entry.id === projectId) ?? null;
    if (!project) throw new Error("That project is no longer available on this machine.");
    if (session.activeProjectId !== projectId) {
      const record = this.sessions.get(targetId);
      const recordClient = record?.client;
      if (!record || !recordClient) throw new Error("The machine session was closed.");
      const result = await recordClient.switchProject(projectId);
      if (!result.ok) {
        throw new Error(result.message?.trim() || `Could not open ${project.displayName}.`);
      }
      // No catalog RPC here. Switching already costs a host scope boot and a
      // socket re-dial, and the reconnect that follows delivers a fresh
      // `projectCatalog` push that `attachClient` folds into `record.projects`
      // (and that every adapter's project state subscribes to). Awaiting one
      // more round-trip only delays the first paint; the switch result already
      // carries the authoritative summary for the project we asked for.
      if (result.project) {
        const switched = result.project;
        const merged = record.projects.some((entry) => entry.id === switched.id)
          ? record.projects.map((entry) => entry.id === switched.id ? switched : entry)
          : [...record.projects, switched];
        // A machine hosts one open project, so the outgoing one stops being
        // open the moment this one does. Leaving both flagged would make the
        // catalog read as two open projects until the push lands.
        record.projects = merged.map((entry) => (
          entry.id === switched.id || entry.isOpen !== true
            ? entry
            : { ...entry, isOpen: false }
        ));
      }
      record.lastStatus = recordClient.getStatus();
      this.rememberCatalog(record);
      project = record.projects.find((entry) => entry.id === projectId) ?? project;
      this.touch(record);
      this.activeTargetId = targetId;
      this.bindRecoveryToActiveSession();
      this.emit();
      session = this.snapshotSession(record);
    }
    return { session, project };
  }

  /** The saved connection of an account machine, by its device id. */
  findAccountMachineEnvironment(machine: Pick<AdeAccountMachine, "deviceId">): WebClientEnvironmentRecord | null {
    if (!machine.deviceId) return null;
    return this.listEnvironments().find((environment) => environment.hostDeviceId === machine.deviceId) ?? null;
  }

  /**
   * The person pressed Disconnect: park the machine and remember it, so a
   * repository tab that opens later does not connect it again on its own.
   */
  async disconnectByUser(targetId: string): Promise<void> {
    // Recorded first: a background connect waiting for admission sees it.
    this.setUserDisconnected(targetId, true);
    await this.park(targetId);
    this.emit();
  }

  /**
   * The person asked to connect this machine: their earlier Disconnect no
   * longer stands. A connect someone asked for does this itself; a caller
   * that waits before it dials (a cloud wake) does it at the click, so a
   * Disconnect pressed meanwhile is newer and wins.
   */
  acceptUserConnect(targetId: string): void {
    this.setUserDisconnected(targetId, false);
  }

  private setUserDisconnected(targetId: string, disconnected: boolean): void {
    if (this.userDisconnected.has(targetId) === disconnected) return;
    if (disconnected) this.userDisconnected.set(targetId, Date.now());
    else this.userDisconnected.delete(targetId);
    writeUserDisconnected(this.userDisconnected);
  }

  async park(targetId: string): Promise<void> {
    const session = this.sessions.get(targetId);
    if (!session || session.parked) return;
    this.releaseClient(session);
    session.parked = true;
    if (this.activeTargetId === targetId) this.activeTargetId = null;
    this.bindRecoveryToActiveSession();
    this.emit();
  }

  async forgetEnvironment(targetId: string): Promise<void> {
    const session = this.sessions.get(targetId);
    const environment = this.environments.get(targetId) ?? session?.environment ?? null;
    const client = session?.client ?? this.primaryClient;
    await client.removeEnvironment(targetId);
    this.environments.delete(targetId);
    this.disposeSession(targetId);
    this.setUserDisconnected(targetId, false);
    if (environment) this.forgetCatalog(machineCatalogKey(environment));
    this.emit();
  }

  /** Drop a machine's cached catalog so a forgotten machine leaves no recents. */
  forgetCatalog(machineKey: string): void {
    this.catalogs.delete(machineKey);
    void this.catalogStore?.removeMachineCatalog(machineKey).catch(() => undefined);
    if (this.lastActiveMachineKey === machineKey) {
      this.lastActiveMachineKey = null;
      void this.catalogStore?.setLastActiveMachineKey(null).catch(() => undefined);
    }
  }

  dispose(): void {
    for (const targetId of [...this.sessions.keys()]) this.disposeSession(targetId);
    bindProjectHostRecoveryClient(null);
    for (const client of this.allClients) client.disconnect();
    this.availableClients.length = 0;
    this.allClients.clear();
    this.listeners.clear();
    this.invalidationListeners.clear();
    this.accountProjectsListeners.clear();
  }

  private createSession(
    environment: WebClientEnvironmentRecord,
    providedClient?: AdeSyncClient,
  ): SessionRecord {
    const client = providedClient ?? this.takeClient();
    const session: SessionRecord = {
      targetId: environment.envId,
      environment,
      client,
      lastStatus: client.getStatus(),
      projects: [],
      lastUsedAt: Date.now(),
      parked: false,
      disconnectedAt: null,
      disposers: [],
    };
    this.attachClient(session, client);
    this.sessions.set(environment.envId, session);
    return session;
  }

  private attachClient(session: SessionRecord, client: AdeSyncClient): void {
    session.client = client;
    session.lastStatus = client.getStatus();
    session.disposers.push(
      client.subscribe(() => {
        if (session.client !== client) return;
        this.recordStatus(session, client.getStatus());
        this.touch(session, false);
        this.emit();
        if (
          session.lastStatus.state === "auth_failed"
          && !this.authCleanupInFlight.has(session.targetId)
        ) {
          this.authCleanupInFlight.add(session.targetId);
          void this.invalidateEnvironment({
            targetId: session.targetId,
            reason: "auth_failed",
          })
            .catch(() => undefined)
            .finally(() => this.authCleanupInFlight.delete(session.targetId));
        }
      }),
      client.onProjectCatalog((payload) => {
        if (session.client !== client) return;
        session.projects = payload.projects;
        this.rememberCatalog(session);
        this.emit();
      }),
      client.onAccountProjectsChanged(() => {
        if (session.client !== client) return;
        for (const listener of [...this.accountProjectsListeners]) listener();
      }),
    );
  }

  private takeClient(): AdeSyncClient {
    const available = this.availableClients.pop();
    if (available) return available;
    if (this.allClients.size >= WEB_MACHINE_SESSION_LIMIT) {
      throw new Error(`All ${WEB_MACHINE_SESSION_LIMIT} browser machine sessions are currently active.`);
    }
    const client = this.clientFactory();
    this.allClients.add(client);
    return client;
  }

  /** A live connection can start without parking another one. A pairing in progress holds a client too. */
  private hasRoom(): boolean {
    let live = this.pairingClients;
    for (const session of this.sessions.values()) if (session.client !== null) live += 1;
    return live < WEB_MACHINE_SESSION_LIMIT;
  }

  private async makeRoom(nextTargetId: string | null): Promise<void> {
    const liveSessions = [...this.sessions.values()].filter(
      (session) => session.client !== null,
    );
    if (liveSessions.length + this.pairingClients < WEB_MACHINE_SESSION_LIMIT) return;
    // A computer under a visible chat or CLI pane is never parked: its chat,
    // draft and running turn stay on screen. The rest go least recently used
    // first, where a pane closing counts as use.
    const lastUsed = (session: SessionRecord) =>
      Math.max(session.lastUsedAt, machineSlotLastHeldAt(session.targetId));
    const candidate = liveSessions
      .filter((session) => (
        session.targetId !== this.activeTargetId
        && session.targetId !== this.protectedTargetId
        && session.targetId !== nextTargetId
        && !this.environmentConnects.has(session.targetId)
        && !isMachineSlotHeld(session.targetId)
      ))
      .sort((a, b) => lastUsed(a) - lastUsed(b))[0];
    if (!candidate) {
      throw new Error(
        `This tab already has ${WEB_MACHINE_SESSION_LIMIT} computers connected, and each one has an open chat or is in use. `
        + "Close a chat or disconnect a computer, then connect again.",
      );
    }
    await this.park(candidate.targetId);
  }

  private async withAdmission<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.admissionTail;
    let release!: () => void;
    this.admissionTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private async invalidateEnvironment(
    invalidation: WebMachineEnvironmentInvalidation,
  ): Promise<void> {
    if (this.invalidationListeners.size === 0) {
      await this.forgetEnvironment(invalidation.targetId);
      return;
    }
    await Promise.all(
      [...this.invalidationListeners].map((listener) => listener(invalidation)),
    );
  }

  private snapshotSession(session: SessionRecord): WebMachineSessionSnapshot {
    const status = session.client?.getStatus() ?? session.lastStatus;
    return {
      targetId: session.targetId,
      environment: session.environment,
      status,
      state: connectionState(session),
      projects: session.projects.slice(),
      lastUsedAt: session.lastUsedAt,
      activeProjectId: status.activeProjectId,
      error: status.error,
    };
  }

  private touch(session: SessionRecord, updateTime = true): void {
    if (updateTime) session.lastUsedAt = Date.now();
  }

  private disposeSession(targetId: string): void {
    const session = this.sessions.get(targetId);
    if (!session) return;
    this.releaseClient(session);
    this.sessions.delete(targetId);
    if (this.activeTargetId === targetId) this.activeTargetId = null;
    this.bindRecoveryToActiveSession();
  }

  /**
   * Keep the project-host recovery UI pointed at the active session's client.
   * That repair terminates a runtime process, so it must only ever reach the
   * machine on screen — never whichever client happened to connect last. With
   * no active session there is nothing safe to act on, so the store is disarmed.
   */
  private bindRecoveryToActiveSession(): void {
    const client = this.activeTargetId
      ? this.sessions.get(this.activeTargetId)?.client ?? null
      : null;
    bindProjectHostRecoveryClient(client);
  }

  /** Takes a new status, and notes when a connection ends ("Last seen"). */
  private recordStatus(session: SessionRecord, status: AdeSyncClientStatus): void {
    if (status.state === "connected") session.disconnectedAt = null;
    else if (session.lastStatus.state === "connected") session.disconnectedAt = Date.now();
    session.lastStatus = status;
  }

  private releaseClient(session: SessionRecord): void {
    const client = session.client;
    if (!client) return;
    this.recordStatus(session, client.getStatus());
    // Parking a live connection ends it here, whatever the client says next.
    if (session.disconnectedAt == null && session.lastStatus.state === "connected") session.disconnectedAt = Date.now();
    for (const dispose of session.disposers.splice(0)) dispose();
    session.client = null;
    this.releaseUnusedClient(client);
  }

  private releaseUnusedClient(client: AdeSyncClient): void {
    client.disconnect();
    if (!this.availableClients.includes(client)) this.availableClients.push(client);
  }

  private emit(): void {
    this.updatedAt = Date.now();
    const snapshot = this.getSnapshot();
    for (const listener of this.listeners) listener(snapshot);
  }
}
