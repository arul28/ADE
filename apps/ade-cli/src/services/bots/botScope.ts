/**
 * DAEX Scouts (`bot` in code): the bots scope, where this machine hosts the
 * scouts whose home it is and that no project runtime here hosts (every
 * scout but a project's CTO with a checkout here).
 *
 * One hidden runtime, like the personal chats' (`personalChatScope.ts`):
 * state at `$ADE_HOME/bots/state`, each scout's memory at
 * `botMemoryRoot(state, botId)`, each scout's working folder at
 * `$ADE_HOME/bots/workspaces/<botId>`. It stays out of the project registry,
 * so it never shows in a project list.
 *
 * It boots at the brain's start only when this machine hosts such a scout;
 * otherwise on the first call that needs one. Once booted, every hosted
 * scout has its services set and its one chat (`ensureIdentitySession` with
 * its `botId`), which starts no agent until a message arrives. It follows the
 * registry (a scout made, moved here or away, deleted) on the registry's own
 * change signal. No poll, no timer.
 */
import fs from "node:fs";
import path from "node:path";
import type { AdeRuntime } from "../../bootstrap";
import type { BufferedEvent } from "../../eventBuffer";
import { BRAND } from "../../../../desktop/src/shared/brand";
import { reportScoutHosted } from "../../../../desktop/src/main/services/analytics/ctoHomeProductAnalytics";
import {
  BOT_SETTING_SCOPE,
  botCopyRef,
  botHomeToCtoHomeRecord,
  botSettingKey,
  ctoBotScopeFor,
} from "../../../../desktop/src/shared/botRegistry";
import { isBotId, type BotId, type BotSummary } from "../../../../desktop/src/shared/types/bots";
import type { RuntimeActivityCounts } from "../../../../desktop/src/shared/types";
import {
  botMemoryRoot,
  createBotServiceRegistry,
  createBotServices,
  disposeBotServices,
  type BotServiceSet,
  type MutableBotServiceRegistry,
} from "../../../../desktop/src/main/services/cto/botServices";
import type { AccountSettingsStore } from "../account/accountSettingsStore";
import type { AccountVaultStore } from "../account/accountVaultStore";
import { readRuntimeBusyFacts, summarizeRuntimeActivity } from "../runtime/runtimeWorkSummary";
import type { CloudBusyFacts } from "../power/cloudKeepAwake";
import { resolveBotsStateRoot, resolveBotsWorkspacesRoot, resolveMachineAdeLayout } from "../projects/machineLayout";
import type { BotsScopeHandle, ScoutsLink } from "./botHostRouter";
import type { BotRegistryStore } from "./botRegistryStore";
import type { BotSeatOwners } from "./botsScopeRouting";
import type { BotScreenSyncHost } from "../sync/botRemoteCommands";
import {
  createMacDesktopSyncStreamFor,
  type MacDesktopSyncStream,
} from "../../../../desktop/src/main/services/macDesktop/macDesktopSyncStream";
import { withRestingCopySources } from "./botRestingCopySources";

// The bots scope runtime's own project id; defined with the routing that
// answers it (`botsScopeRouting.ts`, kept light for the RPC server) and
// re-exported here, its home for every other reader.
export { BOTS_SCOPE_PROJECT_ID } from "./botsScopeRouting";

type Logger = {
  info: (event: string, meta?: Record<string, unknown>) => void;
  warn: (event: string, meta?: Record<string, unknown>) => void;
};

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export type BotsScopeOptions = {
  registry: BotRegistryStore;
  link: () => ScoutsLink | null;
  /** The machine's account stores (null with sync off or signed out of every store). */
  accountStores: () => { settings: AccountSettingsStore; vault: AccountVaultStore } | null;
  /** True when the scout's home is this machine and no project runtime here hosts it (`router.resolve`). */
  hostsHere: (botId: BotId) => boolean;
  localDeviceId: () => string | null;
  localDeviceName?: () => string | null;
  localMachineKey?: () => string | null;
  cloudInstanceId?: () => string | null;
  logger: Logger;
  /**
   * The brain's own endpoint. A scout's chat tells its `daex` commands to call
   * it (`ADE_RUNTIME_SOCKET_PATH`); without it the runtime names a socket in
   * the scope's state folder that nothing serves, and the CLI starts a stray
   * brain there that hosts no scout.
   */
  runtimeSocketPath?: string | null;
  createRuntime?: typeof import("../../bootstrap").createAdeRuntime;
};

export class BotsScope implements BotsScopeHandle {
  private runtimePromise: Promise<AdeRuntime> | null = null;
  /** The runtime once it is up, for the screen's synchronous owner reads. */
  private bootedRuntimeNow: AdeRuntime | null = null;
  /** Which scout each chat is (filled when a scout's chat is made or found). */
  private readonly sessionBots = new Map<string, BotId>();
  /** One host step per scout at a time (set, then its chat). */
  private readonly hosting = new Map<BotId, Promise<BotServiceSet>>();
  private readonly detachers: Array<() => void> = [];
  /** Each hosted scout's model mirror (`ScoutsLink.attachBrain`). */
  private readonly brains = new Map<BotId, { noteIdentityChanged: () => void; stop: () => void }>();
  private stopRegistry: (() => void) | null = null;
  private reconciling: Promise<void> | null = null;
  private reconcileAgain = false;
  /** Deleted scouts whose data here is gone (`purgeDeleted`). */
  private readonly purged = new Set<BotId>();
  /** Deleted scouts whose folders here are gone; their chats may still wait for a boot. */
  private readonly foldersPurged = new Set<BotId>();
  /** The scope booted once to purge a deleted scout's chat (`purgeDeleted`); never again if it failed. */
  private purgeBootTried = false;
  private disposed = false;

  readonly services: MutableBotServiceRegistry;

  constructor(private readonly options: BotsScopeOptions) {
    this.services = createBotServiceRegistry({
      sessionBotId: (sessionId) => this.sessionBots.get(sessionId) ?? null,
    });
  }

  /** The scouts this machine should host here now. Never throws. */
  private wanted(): BotSummary[] {
    try {
      return this.options.registry.list().filter((bot) => this.options.hostsHere(bot.id));
    } catch (error) {
      this.options.logger.warn("bots.scope_wanted_failed", { error: errorText(error) });
      return [];
    }
  }

  /**
   * At the brain's start: boots only when this machine hosts a scout here,
   * and follows the registry from then on (no timer: the registry's change
   * signal rides the settings store's existing sync).
   */
  start(): void {
    if (this.stopRegistry || this.disposed) return;
    this.stopRegistry = this.options.registry.onChange(() => this.scheduleReconcile());
    // Also with none wanted: a scout deleted while this brain was off leaves
    // folders here that go now (no boot for that).
    this.scheduleReconcile();
  }

  private scheduleReconcile(): void {
    if (this.disposed) return;
    if (this.reconciling) {
      this.reconcileAgain = true;
      return;
    }
    this.reconciling = this.reconcile()
      .catch((error: unknown) => this.options.logger.warn("bots.scope_reconcile_failed", { error: errorText(error) }))
      .finally(() => {
        this.reconciling = null;
        if (this.reconcileAgain) {
          this.reconcileAgain = false;
          this.scheduleReconcile();
        }
      });
  }

  /** Hosts every wanted scout; lets go of the ones that moved away or were deleted. Boots only when one is wanted. */
  private async reconcile(): Promise<void> {
    const wanted = this.wanted();
    const wantedIds = new Set(wanted.map((bot) => bot.id));
    if (!wanted.length && !this.runtimePromise) {
      await this.purgeDeleted();
      return;
    }
    for (const set of this.services.list()) {
      if (wantedIds.has(set.botId)) continue;
      // One home at a time: out of the service registry first, so this scope's chat
      // service refuses the scout's sends and holds its routines from now on
      // (its home gate fails closed for a scout it no longer hosts), then
      // its running turn stops, before its services close. The bookkeeping goes
      // with it before the first await, so a host meanwhile starts fresh rather
      // than getting this released set back from `hosting`.
      this.services.remove(set.botId);
      this.hosting.delete(set.botId);
      this.brains.get(set.botId)?.stop();
      this.brains.delete(set.botId);
      for (const [sessionId, botId] of this.sessionBots) if (botId === set.botId) this.sessionBots.delete(sessionId);
      await this.stopScoutTurn(set.botId);
      // A scout deleted or moved away takes its screen with it.
      await this.bootedRuntimeNow?.macDesktopService?.destroyForLane(set.botId).catch(() => undefined);
      this.options.logger.info("bots.scope_released", { botId: set.botId });
      await disposeBotServices(set);
    }
    // A deleted scout's data goes after its release (a moved one keeps it).
    await this.purgeDeleted();
    for (const bot of wanted) {
      if (this.disposed) return;
      await this.hostScout(bot.id).catch((error: unknown) => {
        this.options.logger.warn("bots.scope_host_failed", { botId: bot.id, error: errorText(error) });
      });
    }
  }

  /**
   * The scouts whose data this machine may remove: only those the account
   * holds a `bots.deleted.<id>` tombstone for. A scout that moved away has
   * none (its old chat stays readable here), and a registry that could not be
   * read lists none, so neither ever purges. Never throws.
   */
  private tombstonedNotPurged(): BotId[] {
    try {
      return this.options.registry.read().deleted
        .map((entry) => entry.id)
        .filter((botId) => isBotId(botId)
          && !this.purged.has(botId)
          && !this.services.get(botId)
          && this.options.registry.readSetting(BOT_SETTING_SCOPE, botSettingKey("deleted", botId)) !== undefined);
    } catch (error) {
      this.options.logger.warn("bots.scope_purge_read_failed", { error: errorText(error) });
      return [];
    }
  }

  /**
   * A deleted scout's data here goes for good, as the delete promised: its
   * chat through the chat service's own delete (row, transcript, cache), then
   * its memory folder and its working folder. Idempotent; a step that fails
   * is tried again on the next registry change. The chats need the scope's
   * runtime: with it down, a deleted scout this computer held (its folders
   * are still here: deleted while this brain was off) boots it once, and the
   * boot's own reconcile purges; a computer that never held one never boots.
   */
  private async purgeDeleted(): Promise<void> {
    const ids = this.tombstonedNotPurged();
    if (!ids.length) return;
    const layout = resolveMachineAdeLayout();
    const stateRoot = resolveBotsStateRoot(layout);
    const workspacesRoot = resolveBotsWorkspacesRoot(layout);
    // Both paths are built from an id `isBotId` checked: nothing outside the
    // two roots can be named.
    const foldersOf = (botId: BotId): string[] => [botMemoryRoot(stateRoot, botId), path.join(workspacesRoot, botId)];
    const chat = this.bootedRuntimeNow?.agentChatService ?? null;
    if (!chat && !this.purgeBootTried) {
      const held = ids.filter((botId) => !this.foldersPurged.has(botId) && foldersOf(botId).some((folder) => fs.existsSync(folder)));
      if (held.length) {
        this.purgeBootTried = true;
        this.options.logger.info("bots.scope_purge_boot", { botIds: held });
        void this.getRuntime().catch((error: unknown) => {
          this.options.logger.warn("bots.scope_purge_boot_failed", { error: errorText(error) });
        });
        return;
      }
    }
    for (const botId of ids) {
      if (this.disposed) return;
      // Status rows change every few seconds: nothing to do until a boot.
      if (!chat && this.foldersPurged.has(botId)) continue;
      let complete = Boolean(chat);
      let chats = 0;
      if (chat) {
        try {
          chats = await chat.deleteBotChats(botId);
        } catch (error) {
          complete = false;
          this.options.logger.warn("bots.scope_purge_chat_failed", { botId, error: errorText(error) });
        }
      }
      let foldersGone = true;
      for (const folder of foldersOf(botId)) {
        try {
          await fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
        } catch (error) {
          foldersGone = false;
          this.options.logger.warn("bots.scope_purge_folder_failed", { botId, folder, error: errorText(error) });
        }
      }
      if (foldersGone) this.foldersPurged.add(botId);
      if (complete && foldersGone) {
        this.purged.add(botId);
        this.options.logger.info("bots.scope_purged", { botId, chats });
      }
    }
  }

  /** Stops a released scout's running turn here. Never throws. */
  private async stopScoutTurn(botId: BotId): Promise<void> {
    const chat = this.bootedRuntimeNow?.agentChatService;
    if (!chat) return;
    try {
      if (!(await chat.isCtoThreadBusy(botId))) return;
      const session = (await chat.listBotSessions(botId))[0];
      if (session) await chat.interrupt({ sessionId: session.sessionId });
    } catch (error) {
      this.options.logger.warn("bots.scope_release_stop_failed", { botId, error: errorText(error) });
    }
  }

  private assertNotDisposed(): void {
    if (this.disposed) throw new Error(`${BRAND.BOTS_NAME} have stopped on this computer.`);
  }

  /** Boots the scope when needed and hosts the scout: its services, then its chat. */
  async hostScout(botId: BotId): Promise<{ runtime: AdeRuntime; set: BotServiceSet }> {
    const runtime = await this.getRuntime();
    // Disposal may have started while the scope booted: host nothing it won't see.
    this.assertNotDisposed();
    let pending = this.hosting.get(botId);
    if (!pending) {
      pending = this.host(botId, runtime);
      this.hosting.set(botId, pending);
      pending.catch(() => this.hosting.delete(botId));
    }
    return { runtime, set: await pending };
  }

  private async host(botId: BotId, runtime: AdeRuntime): Promise<BotServiceSet> {
    this.assertNotDisposed();
    const bot = this.options.registry.get(botId);
    if (!bot) throw new Error(`No ${BRAND.BOT_NOUN} ${botId} is on this account.`);
    const chat = runtime.agentChatService;
    if (!chat) throw new Error(`The ${BRAND.BOTS_NOUN}' chat service isn't running here.`);
    let set = this.services.get(botId);
    if (!set) {
      set = this.buildSet(bot, runtime, chat);
      this.services.add(set);
      // Its model: the account's brain row and its own pick, kept the same here.
      const link = this.options.link();
      if (link) this.brains.set(botId, link.attachBrain(botId, set.state));
    }
    // Its one chat, made now so its routines and asks have somewhere to land.
    // A chat starts no agent until a message arrives.
    const workspace = path.join(resolveBotsWorkspacesRoot(resolveMachineAdeLayout()), botId);
    fs.mkdirSync(workspace, { recursive: true, mode: 0o700 });
    const laneId = await this.laneId(runtime);
    this.assertNotDisposed();
    const needsAdopt = Boolean(set.accountCopy && !set.accountCopy.isTakenForCurrentHome());
    const session = await chat.ensureIdentitySession({
      identityKey: "cto",
      botId,
      laneId,
      ...(bot.brain?.modelId ? { modelId: bot.brain.modelId } : {}),
      ...(bot.brain?.reasoningEffort ? { reasoningEffort: bot.brain.reasoningEffort } : {}),
      permissionMode: "full-auto",
    }, needsAdopt ? { skipIntro: true } : undefined);
    this.assertNotDisposed();
    this.sessionBots.set(session.id, botId);
    // If this computer was offline when the scout moved here (so the mover's
    // `adoptAccountCopy` call didn't reach it), land its notes, routines and
    // conversation automatically as soon as this scope hosts it.
    if (needsAdopt && set.accountCopy) {
      await set.accountCopy.adopt({}).catch((error: unknown) => {
        this.options.logger.warn("bots.scope_auto_adopt_failed", { botId, error: errorText(error) });
      });
    }
    reportScoutHosted(runtime.productAnalyticsService);
    return set;
  }

  private buildSet(bot: BotSummary, runtime: AdeRuntime, chat: NonNullable<AdeRuntime["agentChatService"]>): BotServiceSet {
    const link = this.options.link();
    if (!link) throw new Error(`${BRAND.BOTS_NAME} aren't ready on this computer yet.`);
    const stores = this.options.accountStores();
    const origin = bot.project?.origin ?? null;
    const botId = bot.id;
    // A scout that is not a project's CTO is named and described by its
    // registry record, read on every identity read (a rename lands on the
    // next turn); the last record seen stands in while the registry can't be read.
    let lastSeen = bot;
    const current = (): BotSummary => {
      const now = this.options.registry.get(botId);
      if (now) lastSeen = now;
      return lastSeen;
    };
    const scoutIdentity = bot.kind === "bot"
      ? () => {
          const seen = current();
          return { name: seen.name, projectName: seen.project?.name?.trim() || seen.project?.origin || null };
        }
      : null;
    return createBotServices({
      botId,
      host: { kind: "machine" },
      adeDir: botMemoryRoot(runtime.projectRoot, botId),
      projectId: botId,
      db: runtime.db,
      vault: stores?.vault ?? null,
      settings: stores
        ? {
            get: (scope, key) => stores.settings.get(scope, key),
            set: (scope, key, value) => stores.settings.set(scope, key, value),
            sync: () => stores.settings.sync(),
          }
        : null,
      aboutYou: link.aboutYou,
      skillShelf: link.skillShelf,
      logger: this.options.logger,
      ...(scoutIdentity ? { scoutIdentity } : {}),
      onIdentityChanged: () => this.brains.get(botId)?.noteIdentityChanged(),
      // Read live: a project change re-tags what it sees on its next skill read.
      readProject: () => {
        const project = current().project;
        return {
          ...(project ? { project } : {}),
          projectScope: project
            ? ctoBotScopeFor({ origin: project.origin ?? null, deviceId: project.localDeviceId ?? null, projectId: null })
            : null,
        };
      },
      copyRef: botCopyRef(bot, origin),
      readHome: () => {
        const home = this.options.registry.get(botId)?.home ?? null;
        return home ? botHomeToCtoHomeRecord(home) : null;
      },
      deviceId: this.options.localDeviceId,
      deviceName: this.options.localDeviceName ?? (() => null),
      ...(this.options.localMachineKey ? { machineKey: this.options.localMachineKey } : {}),
      ...(this.options.cloudInstanceId ? { cloudInstanceId: this.options.cloudInstanceId } : {}),
      chat: {
        // On a DAEX Cloud home: also what screens show while it rests (tools, models).
        readSources: withRestingCopySources({
          readSources: () => chat.readCtoAccountCopySources(botId),
          chat: () => chat,
          toolUse: () => runtime.sessionToolUse,
          sessionId: async () => (await chat.listBotSessions(botId))[0]?.sessionId ?? null,
          logger: this.options.logger,
        }),
        replaceRoutines: (routines) => chat.replaceCtoRoutines(routines, botId),
        ...(link.importConversation
          ? {
            importConversation: async ({ copy, fromHome }) => {
              const laneId = await this.laneId(runtime);
              return await link.importConversation!({
                botId,
                chatBotId: botId,
                copy,
                fromHome,
                laneId,
                importIntoChat: (importArgs) => chat.importMovedBotTranscript(importArgs),
              });
            },
          }
          : {}),
        startFreshThread: () => chat.startFreshCtoThread(botId),
        threadIsBusy: () => chat.isCtoThreadBusy(botId),
      },
    });
  }

  /** A chat event in this scope: a scout's turn ended, so its account copy saves. */
  noteChatEvent(sessionId: string): void {
    const botId = this.sessionBots.get(sessionId);
    if (!botId) return;
    try {
      this.services.get(botId)?.accountCopy?.noteTurnEnded();
    } catch (error) {
      this.options.logger.warn("bots.scope_copy_note_failed", { botId, error: errorText(error) });
    }
  }

  async laneId(runtime: AdeRuntime): Promise<string> {
    const lanes = await runtime.laneService.list({ includeArchived: false, includeStatus: false });
    const primary = lanes.find((lane) => lane.laneType === "primary") ?? lanes[0];
    if (!primary) throw new Error(`The ${BRAND.BOTS_NOUN}' workspace is unavailable.`);
    return primary.id;
  }

  /**
   * Each scout as the owner of its own screen (`BotSeatOwners`). Only a scout
   * hosted here owns one; a chat that is no scout's owns none.
   */
  readonly seats: BotSeatOwners = {
    ownerOfChat: (chatSessionId) => {
      const owner = this.bootedRuntimeNow?.agentChatService?.sessionScoutOwnerNow?.(chatSessionId) ?? null;
      return owner && this.services.get(owner) ? owner : null;
    },
    scoutOfMainChat: (chatSessionId) => this.sessionBots.get(chatSessionId) ?? null,
    workspace: (botId) => (isBotId(botId) ? path.join(resolveBotsWorkspacesRoot(resolveMachineAdeLayout()), botId) : null),
    name: (botId) => (isBotId(botId) ? this.options.registry.get(botId)?.name ?? null : null),
  };

  /** True for a scout this scope hosts now. */
  hostsScoutNow(botId: string): boolean {
    return isBotId(botId) && Boolean(this.services.get(botId));
  }

  /** The sync viewers' fan-out of the scouts' screens, made on first watch, one per runtime. */
  private screenFanout: { runtime: AdeRuntime; stream: MacDesktopSyncStream } | null = null;

  /**
   * A scout's own screen for a sync viewer (`bots.screenSubscribe`), or null
   * when this scope does not host the scout, is down, or holds no screen for
   * it. Never boots the scope and never starts a screen: a viewer only joins
   * one the scout has open.
   */
  screenHost(botId: BotId): BotScreenSyncHost | null {
    const runtime = this.bootedRuntimeNow;
    const seat = runtime?.macDesktopService ?? null;
    if (!runtime || !seat || !this.hostsScoutNow(botId) || !seat.hasDisplaySync(botId)) return null;
    return {
      subscribe: async (args) => {
        if (this.screenFanout?.runtime !== runtime) {
          this.screenFanout?.stream.dispose();
          this.screenFanout = { runtime, stream: createMacDesktopSyncStreamFor(seat, runtime.logger) };
        }
        return await this.screenFanout.stream.subscribe({ ...args, laneId: botId });
      },
      stop: async () => await seat.stop({ laneId: botId }),
    };
  }

  /** Ends one viewer's scout screen stream; only the connection that subscribed may. */
  unsubscribeScreen(subscriptionId: string, connectionId: string | null): { ok: boolean } {
    return this.screenFanout?.stream.unsubscribe(subscriptionId, connectionId) ?? { ok: false };
  }

  /** A sync socket closed: the scout screen streams it held end. */
  releaseScreenConnection(connectionId: string): void {
    this.screenFanout?.stream.releaseConnection(connectionId);
  }

  /** The runtime if booted; never boots it. */
  async bootedRuntime(): Promise<AdeRuntime | null> {
    return await this.runtimePromise?.catch(() => null) ?? null;
  }

  /** The runtime only if it is already up; never boots it. */
  peekRuntime(): Promise<AdeRuntime> | null {
    return this.runtimePromise;
  }

  /** The runtime, booting it when needed (an answer to an ask a scout here sent). */
  async runtimeForDelivery(): Promise<AdeRuntime> {
    return await this.getRuntime();
  }

  /** Never boots the runtime to answer. */
  async activitySummary(): Promise<RuntimeActivityCounts> {
    const runtime = await this.bootedRuntime();
    return runtime ? summarizeRuntimeActivity(runtime) : { activeAgentTurns: 0, activeWorkSessions: 0 };
  }

  /** The cloud busy list's read; never boots the runtime. */
  async busyFacts(): Promise<Pick<CloudBusyFacts, "chats" | "terminals" | "watchedTerminals">> {
    const runtime = await this.bootedRuntime();
    return runtime ? readRuntimeBusyFacts(runtime) : { chats: [], terminals: [] };
  }

  /**
   * The scope's chat events as they happen (no replay), only while it is up:
   * a subscriber of `bots.subscribeEvents` with `chatEvents` sees its scouts'
   * chats stream. Never boots the runtime; answers null when it is down.
   */
  async subscribeChatEvents(listener: (event: BufferedEvent, eventEpoch: string) => void): Promise<(() => void) | null> {
    const runtime = await this.bootedRuntime();
    if (!runtime) return null;
    const epoch = runtime.eventBuffer.epoch();
    return runtime.eventBuffer.subscribe((event) => listener(event, epoch));
  }

  /** Hear a chat service's scout status changes (the link writes the rows). */
  private attachStatus(runtime: AdeRuntime): void {
    const link = this.options.link();
    const chat = runtime.agentChatService;
    if (link && chat) this.detachers.push(link.attachChatService(chat));
  }

  private async getRuntime(): Promise<AdeRuntime> {
    this.assertNotDisposed();
    if (this.runtimePromise) {
      const runtime = await this.runtimePromise;
      this.assertNotDisposed();
      return runtime;
    }
    const booting = this.createRuntime();
    this.runtimePromise = booting;
    try {
      const runtime = await booting;
      // Disposed while it booted: `dispose` took this boot's promise and
      // closes the runtime once it is up; attach nothing to it here.
      this.assertNotDisposed();
      this.bootedRuntimeNow = runtime;
      this.attachStatus(runtime);
      // A deleted scout's chats wait for a booted runtime: they go now.
      this.scheduleReconcile();
      return runtime;
    } catch (error) {
      if (this.runtimePromise === booting) this.runtimePromise = null;
      throw error;
    }
  }

  private async createRuntime(): Promise<AdeRuntime> {
    const layout = resolveMachineAdeLayout();
    const stateRoot = resolveBotsStateRoot(layout);
    const workspaceRoot = resolveBotsWorkspacesRoot(layout);
    fs.mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
    fs.mkdirSync(workspaceRoot, { recursive: true, mode: 0o700 });
    const createRuntime = this.options.createRuntime ?? (await import("../../bootstrap")).createAdeRuntime;
    this.options.logger.info("bots.scope_boot", {});
    return await createRuntime({
      projectRoot: stateRoot,
      workspaceRoot,
      primaryWorktreePath: workspaceRoot,
      ...(this.options.runtimeSocketPath ? { runtimeSocketPath: this.options.runtimeSocketPath } : {}),
      chatRuntime: "agent",
      runtimeProfile: "chat",
      publishPushEvents: false,
      syncRuntime: { enabled: false },
      computerSettings: () => this.options.accountStores()?.settings ?? null,
      scouts: {
        link: this.options.link,
        botsScope: {
          services: this.services,
          noteChatEvent: (sessionId) => this.noteChatEvent(sessionId),
          seats: this.seats,
        },
      },
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    // Taken before any await: a boot still running finishes into this promise
    // and is closed below, whatever its own waiters do meanwhile.
    const pending = this.runtimePromise;
    this.runtimePromise = null;
    this.stopRegistry?.();
    this.stopRegistry = null;
    for (const detach of this.detachers.splice(0)) detach();
    for (const brain of this.brains.values()) brain.stop();
    this.brains.clear();
    const sets = this.services.list();
    for (const set of sets) this.services.remove(set.botId);
    await Promise.all(sets.map((set) => disposeBotServices(set)));
    this.screenFanout?.stream.dispose();
    this.screenFanout = null;
    this.bootedRuntimeNow = null;
    const runtime = await pending?.catch(() => null);
    await runtime?.dispose();
  }
}
