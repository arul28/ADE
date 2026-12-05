/**
 * DAEX Scouts (`bot` in code): one scout's services.
 *
 * Before scouts, a project runtime built one CTO service set (state, memory,
 * learning, account copy) once. Now that set exists per scout, so several
 * scouts can live in one runtime (the home's bots scope), each with its own
 * memory, and a project's CTO is simply the scout `ctoBotIdFor(...)`.
 *
 * - A project runtime keeps the set it already builds and wraps it as a
 *   registry of one (`projectBotServiceSet`, `createBotServiceRegistry`):
 *   same files under `.ade/cto/`, same `cto_identity_state` row, same kv keys
 *   (`kvSuffix` ""), same account copy item.
 * - Any other scout gets its own memory root with the same layout
 *   (`<root>/cto/MEMORY.md`, `RULES.md`, `open-work.json`, `story.json`,
 *   `archive.db`, `learning/`), so `createCtoStateService` and
 *   `createCtoMemoryService` work on it unchanged, with the scout id as the
 *   project id of its identity row, and `:<botId>` on its kv keys.
 * - Every scout reads the notes about the person through one account-wide
 *   store (`aboutYouStore.ts`) and its skills from the shared shelf
 *   (`skillShelf.ts`), filtered by its project note.
 *
 * `migrateProjectToScouts` is the one-time move of a project's skills and
 * `USER.md` lines onto the shelf and into "about you", run when a project
 * opens on a build that has scouts. Nothing is lost and nothing old changes:
 * see the function.
 */
import fs from "node:fs";
import path from "node:path";
import type { BotCopyRef } from "../../../shared/botRegistry";
import type { BotHost, BotId, BotProjectNote } from "../../../shared/types/bots";
import type { CtoHomeMachineRecord } from "../../../shared/ctoHomeMachine";
import { writeTextAtomic } from "../shared/utils";
import type { AdeDb } from "../state/kvDb";
import { createCtoStateService, type CtoScoutIdentity, type CtoStateService } from "./ctoStateService";
import { createCtoMemoryService, type CtoMemoryService } from "./ctoMemoryService";
import type { CtoLearningService } from "./ctoLearningService";
import {
  createCtoAccountCopyService,
  type CtoAccountCopyService,
  type CtoAccountCopyServiceArgs,
  type CtoAccountCopySettings,
  type CtoAccountCopyVault,
} from "./ctoAccountCopyService";
import { migrateProjectSkills, skillShelfView, type SkillMigrationReport, type SkillShelfFilter } from "./skillShelf";

export type BotServicesLogger = {
  info?: (event: string, meta?: Record<string, unknown>) => void;
  warn: (event: string, meta?: Record<string, unknown>) => void;
};

/* ── Shared by every scout ── */

/**
 * "About you": one note for every scout, across projects and machines
 * (`createAboutYouStore`). `write` names the revision the text was based on:
 * `changed` when it moved since (read again), `refused` over the cap.
 */
export type AboutYouWriteAnswer = "saved" | "changed" | "refused";
export type AboutYouStore = {
  read(): { text: string; revision: string | null };
  write(text: string, baseRevision: string | null): AboutYouWriteAnswer;
};

/**
 * One skill on the shared shelf. `projectOrigin` null (and no
 * `projectScope`): every scout sees it. `projectScope` is the canonical tag
 * (`repo:…` or a no-origin project's `local:…`, as `ctoBotScopeFor`).
 */
export type SharedSkill = {
  name: string;
  text: string;
  projectOrigin: string | null;
  projectScope?: string | null;
  updatedAt?: string | null;
  revision?: string | null;
};

/** The shared shelf (`createSkillShelf`). `write` with `baseRevision`: only while the skill still has it (null: only a new one). */
export type SkillShelf = {
  list(filter: { projectOrigin: string | null; projectScope?: string | null }): SharedSkill[];
  read(name: string): SharedSkill | null;
  write(skill: SharedSkill, baseRevision?: string | null): "saved" | "changed" | "refused";
  remove(name: string): boolean;
};

/* ── One scout ── */

export type BotServiceSet = {
  botId: BotId;
  host: BotHost;
  state: CtoStateService;
  memory: CtoMemoryService;
  /** The learning journal behind `memory` (rules, skills, undo). */
  learning: Pick<CtoMemoryService, "beginLearningTurn" | "finishLearningTurn" | "undoLearned" | "listSkills" | "readSkill">;
  accountCopy: CtoAccountCopyService | null;
  /** "" in a project runtime (its legacy kv keys); `:<botId>` anywhere else. Append to every per-CTO kv key. */
  kvSuffix: string;
};

export type BotServiceRegistry = {
  get(botId: BotId): BotServiceSet | null;
  /** The scout a chat session belongs to (its `botId`; in a project runtime, its CTO session). */
  forSession(sessionId: string): BotServiceSet | null;
  list(): BotServiceSet[];
};

/** The kv suffix of a scout: none for a project-hosted one, so a project's CTO keeps its keys. */
export function botKvSuffix(botId: BotId, host: BotHost): string {
  return host.kind === "project" ? "" : `:${botId}`;
}

/** The kv store with every key suffixed (`kvSuffix`); lives beside the stall judge host, which uses it first. */
export { suffixedKv, type BotKvDb } from "./ctoStallJudgeHost";

/** A scout's memory root in the bots scope: `<botsStateDir>/memory/<botId>` (its `cto/` folder is inside). */
export function botMemoryRoot(botsStateDir: string, botId: BotId): string {
  return path.join(botsStateDir, "memory", botId);
}

/** The thread hooks the account copy needs from the chat service, for this scout's chat. */
export type BotCopyChatHooks = Pick<
  CtoAccountCopyServiceArgs,
  "readSources" | "replaceRoutines" | "importConversation" | "startFreshThread" | "threadIsBusy" | "onMoveLanded"
>;

export type CreateBotServicesArgs = {
  botId: BotId;
  host: BotHost;
  /** The scout's memory root: its `cto/` folder is inside (`botMemoryRoot` for the bots scope). */
  adeDir: string;
  /** The id its identity row is keyed by: the scout id in the bots scope. */
  projectId: string;
  db: AdeDb;
  vault: CtoAccountCopyVault | null;
  settings: CtoAccountCopySettings | null;
  aboutYou: AboutYouStore;
  skillShelf: SkillShelf;
  logger: BotServicesLogger;
  /** The scout's project note, for which tagged skills it sees. */
  project?: BotProjectNote;
  /** A no-origin project's `local:` scope, when the note names one (`ctoBotScopeFor`). */
  projectScope?: string | null;
  /**
   * Its project note and scope read live, in place of `project` and
   * `projectScope`: a scout whose project changes sees (and tags new skills
   * for) the new project on its next skill read.
   */
  readProject?: (() => { project?: BotProjectNote; projectScope: string | null }) | null;
  /** Where its copy lives (`botCopyRef`); null: no account copy (signed out, or a CTO with no origin). */
  copyRef?: BotCopyRef | null;
  /** Its home (`bots.home.<id>` as a record, `botHomeToCtoHomeRecord`); for a migrated CTO leave it out. */
  readHome?: (() => CtoHomeMachineRecord | null) | null;
  /** This machine's sync device id and name. */
  deviceId?: () => string | null;
  deviceName?: () => string | null;
  machineKey?: () => string | null;
  cloudInstanceId?: () => string | null;
  /** The chat service's hooks for this scout's chat; without them, no account copy. */
  chat?: BotCopyChatHooks | null;
  /**
   * Who the scout is, read live from its registry record: a scout that is not
   * a project's CTO (`bot_…`). Its name and persona seed its identity and its
   * prompt opens as a scout's (`createCtoStateService`'s `scoutIdentity`).
   * Left out for a project's CTO, which keeps the CTO's identity.
   */
  scoutIdentity?: (() => CtoScoutIdentity) | null;
  /** After its identity changes (beside the account copy's save): the home's model mirror. */
  onIdentityChanged?: (() => void) | null;
  /** Passed to `createCtoStateService` as is. */
  getLiveStateSources?: Parameters<typeof createCtoStateService>[0]["getLiveStateSources"];
  capabilities?: Parameters<typeof createCtoStateService>[0]["capabilities"];
};

/**
 * Builds one scout's set. Opens nothing heavy: the archive opens on first
 * use. Call `disposeBotServices` when the scout leaves the runtime.
 */
export function createBotServices(args: CreateBotServicesArgs): BotServiceSet {
  const kvSuffix = botKvSuffix(args.botId, args.host);
  const readProject = args.readProject ?? null;
  const filter: SkillShelfFilter = readProject
    ? {
        get projectOrigin() {
          return readProject().project?.origin ?? null;
        },
        get projectScope() {
          return readProject().projectScope ?? null;
        },
      }
    : { projectOrigin: args.project?.origin ?? null, projectScope: args.projectScope ?? null };
  const accountCopyRef: { current: CtoAccountCopyService | null } = { current: null };
  const projectCtoDir = args.host.kind === "project" ? path.join(args.adeDir, "cto") : null;
  const memory = createCtoMemoryService({
    adeDir: args.adeDir,
    logger: args.logger,
    aboutYou: args.aboutYou,
    skillStore: skillShelfView({ shelf: args.skillShelf, filter, projectCtoDir }),
    onChanged: () => accountCopyRef.current?.noteTurnEnded(),
  });
  const state = createCtoStateService({
    db: args.db,
    projectId: args.projectId,
    adeDir: args.adeDir,
    ctoMemoryService: memory,
    onIdentityChanged: () => {
      accountCopyRef.current?.noteTurnEnded();
      args.onIdentityChanged?.();
    },
    ...(args.scoutIdentity ? { scoutIdentity: args.scoutIdentity } : {}),
    ...(args.getLiveStateSources ? { getLiveStateSources: args.getLiveStateSources } : {}),
    ...(args.capabilities ? { capabilities: args.capabilities } : {}),
  });
  const ref = args.copyRef ?? null;
  const accountCopy = ref && args.vault && args.chat
    ? createCtoAccountCopyService({
      adeDir: args.adeDir,
      repoScope: () => ref.scope,
      copyRef: () => ref,
      ...(args.readHome ? { readBotHome: args.readHome } : {}),
      vault: args.vault,
      settings: args.settings,
      deviceId: args.deviceId ?? (() => null),
      deviceName: args.deviceName ?? (() => null),
      ...(args.machineKey ? { machineKey: args.machineKey } : {}),
      ...(args.cloudInstanceId ? { cloudInstanceId: args.cloudInstanceId } : {}),
      ctoState: state,
      ctoMemory: memory,
      ...args.chat,
      logger: args.logger,
    })
    : null;
  accountCopyRef.current = accountCopy;
  return {
    botId: args.botId,
    host: args.host,
    state,
    memory,
    learning: memory,
    accountCopy,
    kvSuffix,
  };
}

/** Saves what is waiting and closes the archive. Never throws. */
export async function disposeBotServices(set: BotServiceSet): Promise<void> {
  try {
    await set.accountCopy?.dispose();
  } catch {
    // Best effort at teardown.
  }
  try {
    set.memory.close();
  } catch {
    // Best effort at teardown.
  }
}

/**
 * A project runtime's CTO as a scout: the services it already built, as
 * they are (same files, same identity row, same kv keys, same copy item).
 */
export function projectBotServiceSet(args: {
  botId: BotId;
  projectId: string;
  origin: string | null;
  state: CtoStateService;
  memory: CtoMemoryService;
  accountCopy: CtoAccountCopyService | null;
}): BotServiceSet {
  const host: BotHost = { kind: "project", projectId: args.projectId, origin: args.origin };
  return {
    botId: args.botId,
    host,
    state: args.state,
    memory: args.memory,
    learning: args.memory,
    accountCopy: args.accountCopy,
    kvSuffix: "",
  };
}

export type MutableBotServiceRegistry = BotServiceRegistry & {
  add(set: BotServiceSet): void;
  /** Takes a scout out (deleted, or moved away); the caller disposes it. */
  remove(botId: BotId): BotServiceSet | null;
};

/**
 * The registry a runtime hands its chat service. `sessionBotId` answers
 * which scout a session is (the chat service knows: a session's `botId`, or
 * in a project runtime its CTO identity session); with exactly one scout and
 * no answer, a CTO-identity session is that one.
 */
export function createBotServiceRegistry(args: {
  sets?: readonly BotServiceSet[];
  sessionBotId: (sessionId: string) => BotId | null;
  /** In a project runtime: is this the CTO's chat? Lets a registry of one answer for a session with no botId. */
  isCtoSession?: (sessionId: string) => boolean;
}): MutableBotServiceRegistry {
  const sets = new Map<BotId, BotServiceSet>((args.sets ?? []).map((set) => [set.botId, set]));
  return {
    get: (botId) => sets.get(botId) ?? null,
    forSession: (sessionId) => {
      const botId = args.sessionBotId(sessionId);
      if (botId) return sets.get(botId) ?? null;
      if (sets.size === 1 && args.isCtoSession?.(sessionId)) return [...sets.values()][0] ?? null;
      return null;
    },
    list: () => [...sets.values()],
    add: (set) => {
      sets.set(set.botId, set);
    },
    remove: (botId) => {
      const set = sets.get(botId) ?? null;
      sets.delete(botId);
      return set;
    },
  };
}

/* ── The one-time move of a project into scouts ── */

export const SCOUTS_MIGRATION_REPORT_FILE = "scouts-migration.json";

export type ScoutsMigrationReport = {
  v: 1;
  at: string;
  skills: SkillMigrationReport;
  aboutYou: {
    /** The notes about the person as the account now has them, in bytes. */
    bytes: number;
    /** Lines that did not fit under the cap, kept in `USER.overflow.md` beside `USER.md`. */
    keptLocal: string[];
  };
};

/**
 * Runs when a project opens on a build that has scouts, every time (it is
 * idempotent and cheap):
 *
 * 1. Each skill in `.ade/cto/skills/` goes on the shared shelf, tagged with
 *    this project, unless the shelf has it already. One that does not fit
 *    (the shelf holds 40), is over 8 KB, or whose name another project's
 *    skill took stays in the folder; the project's CTO still sees it there.
 *    The folder is never changed, so an older build reads what it always did.
 *    Which skills moved is kept in `.ade/cto/skills-on-shelf.json` with their
 *    text's hash, so a second run moves nothing (and a skill an older build
 *    edited since follows onto the shelf when nobody changed it there).
 * 2. Reading "about you" once joins `<ADE home>/cto/USER.md` with the
 *    account's notes: the account's lines first, then this machine's new ones
 *    while they fit 2 KB; the rest go to `USER.overflow.md`, never dropped.
 *    `USER.md` itself becomes the joined text, which an older build reads.
 * 3. The report is written to `.ade/cto/scouts-migration.json` (never to
 *    `preferences.json` or `identity.yaml`, which older builds rewrite).
 */
export function migrateProjectToScouts(args: {
  /** The project's `.ade/cto`. */
  projectCtoDir: string;
  projectOrigin: string | null;
  projectScope: string | null;
  shelf: Parameters<typeof migrateProjectSkills>[0]["shelf"];
  aboutYou: AboutYouStore & { overflow?: () => string[] };
  logger?: BotServicesLogger | null;
  now?: () => number;
}): ScoutsMigrationReport {
  const skills = migrateProjectSkills({
    shelf: args.shelf,
    projectCtoDir: args.projectCtoDir,
    projectOrigin: args.projectOrigin,
    projectScope: args.projectScope,
    logger: args.logger ?? null,
  });
  const notes = args.aboutYou.read();
  const report: ScoutsMigrationReport = {
    v: 1,
    at: new Date(args.now?.() ?? Date.now()).toISOString(),
    skills,
    aboutYou: { bytes: Buffer.byteLength(notes.text, "utf8"), keptLocal: args.aboutYou.overflow?.() ?? [] },
  };
  try {
    const target = path.join(args.projectCtoDir, SCOUTS_MIGRATION_REPORT_FILE);
    const previous = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null;
    const { at: _at, ...stable } = report;
    const previousStable = previous ? (() => {
      try {
        const { at: _old, ...rest } = JSON.parse(previous) as ScoutsMigrationReport;
        return JSON.stringify(rest);
      } catch {
        return null;
      }
    })() : null;
    // Written only when something changed, so a second run changes nothing on disk.
    if (previousStable !== JSON.stringify(stable)) {
      fs.mkdirSync(args.projectCtoDir, { recursive: true });
      writeTextAtomic(target, `${JSON.stringify(report, null, 2)}\n`);
    }
  } catch (error) {
    args.logger?.warn("bots.migration_report_write_failed", { error: error instanceof Error ? error.message : String(error) });
  }
  return report;
}

export type { CtoLearningService, CtoAccountCopyVault, CtoAccountCopySettings };
