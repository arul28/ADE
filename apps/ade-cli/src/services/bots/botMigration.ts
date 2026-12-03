/**
 * DAEX Scouts (`bot` in code): a project's CTO carried over into the
 * account's scouts, when the project opens on a build that has them.
 *
 * Two parts, both idempotent and both safe to run on every open:
 *
 * 1. The registry rows (`writeProjectCtoRows`). Every machine computes the
 *    same id (`ctoBotIdFor`), so two machines opening the project at once
 *    write the same rows. Only missing rows are written; a row any client
 *    already wrote (a rename, a move, a look) is never overwritten. A deleted
 *    CTO (either tombstone) is never written again: nothing is made back.
 *    - name: `identity.name` when the person changed it from "CTO", else
 *      "<Project> CTO";
 *    - look: `legacyAvatarToBotLook(identity.avatar)`, the colour kept;
 *    - project note: the origin (or, with none, this machine's device id);
 *    - a renamed repository (`repositoryKeys`): one CTO for all its addresses,
 *      the oldest, which lists them in its project note. A computer that does
 *      not know the addresses yet makes none (`addresses_unknown`): it would
 *      be a second CTO, and its home claim would move the first one.
 *    - home: mirrored from `cto.homeMachine` when the repository has one;
 *      else, when this open makes the CTO (writes its `bot` row), this
 *      computer, which has the project. Only the maker claims: a machine that
 *      finds the CTO already made never writes a home, so a later open
 *      elsewhere can't take it. Never a DAEX Cloud computer (it exists for
 *      its one lane); the caller passes no `thisMachine` there.
 * 2. The one-time move of the project's skills and `USER.md` lines onto the
 *    shared shelf and into "about you" (`migrateProjectToScouts`).
 *
 * The CTO's session, memory, routines and kv stay where they are: the
 * project runtime keeps hosting it under `identityKey: "cto"` with no `botId`.
 */
import {
  BOT_SETTING_SCOPE,
  botSettingKey,
  ctoBotIdFor,
  ctoBotScopeFor,
  ctoHomeRecordToBotHome,
  legacyAvatarToBotLook,
  normalizeBotName,
} from "../../../../desktop/src/shared/botRegistry";
import { accountRepoScopeKey } from "../../../../desktop/src/shared/accountSettingsScope";
import { CTO_HOME_SETTING_KEY, isCtoHomeMachineRecord } from "../../../../desktop/src/shared/ctoHomeMachine";
import type { RepositoryKeys } from "../../../../desktop/src/shared/repositoryAliases";
import type { BotId, BotRecord, BotRegistryWrite } from "../../../../desktop/src/shared/types/bots";
import type { CtoAvatarLook, CtoPersonality } from "../../../../desktop/src/shared/types/cto";
import {
  migrateProjectToScouts,
  type AboutYouStore,
  type BotServicesLogger,
  type ScoutsMigrationReport,
} from "../../../../desktop/src/main/services/cto/botServices";
import type { BotRegistryStore } from "./botRegistryStore";

/** The CTO's id for a project on this machine, or null when neither an origin nor a device id can name it. */
export function projectCtoBotId(project: { origin: string | null; deviceId: string | null; projectId: string }): BotId | null {
  const scope = ctoBotScopeFor({ origin: project.origin, deviceId: project.deviceId, projectId: project.projectId });
  return scope ? ctoBotIdFor(scope) : null;
}

export type ProjectCtoRowsOutcome =
  | { outcome: "written"; botId: BotId; rows: BotRegistryWrite["part"][] }
  | { outcome: "present"; botId: BotId }
  | { outcome: "deleted"; botId: BotId }
  | { outcome: "unavailable"; botId: BotId | null; reason: "no_account" | "no_scope" | "refused" | "addresses_unknown" | "account_unread"; message?: string };

/** The name a carried-over CTO gets: the person's own, else "<Project> CTO". */
export function migratedCtoName(identityName: string | null | undefined, projectName: string): string {
  const own = normalizeBotName(identityName ?? "");
  if (own && own.toLowerCase() !== "cto") return own;
  return normalizeBotName(`${projectName.trim() || "Project"} CTO`) ?? "CTO";
}

/**
 * Writes the project CTO's registry rows that are missing. Never throws; the
 * outcome says what happened.
 */
export async function writeProjectCtoRows(args: {
  registry: BotRegistryStore;
  project: { projectId: string; displayName: string; origin: string | null; deviceId: string | null };
  identity: () => { name?: string | null; avatar?: CtoAvatarLook | null; personality?: CtoPersonality | null } | null;
  /** This computer, the home a CTO it makes gets; absent on a DAEX Cloud computer or with no device id. */
  thisMachine?: { deviceId: string | null; name: () => Promise<string | null> | string | null; hostname?: string | null } | null;
  /** The repository's addresses as this computer proved them; null with no repository, or signed out. */
  keys?: RepositoryKeys | null;
  /** False: make a CTO even when the addresses are still unknown (they were waited for). */
  waitForAddresses?: boolean;
  now?: () => Date;
  logger?: BotServicesLogger | null;
}): Promise<ProjectCtoRowsOutcome> {
  const ownId = projectCtoBotId(args.project);
  if (!ownId) return { outcome: "unavailable", botId: null, reason: "no_scope" };
  if (!args.registry.available()) return { outcome: "unavailable", botId: ownId, reason: "no_account" };
  // A new computer starts with an empty copy of the account, where every CTO
  // looks missing: read the account before writing one over the person's.
  if (!args.registry.get(ownId)?.home && !(await args.registry.synced())) {
    return { outcome: "unavailable", botId: ownId, reason: "account_unread" };
  }
  const addresses = args.keys?.aliasesKnown ? args.keys.read : [];
  const addressIds = new Set<BotId>(addresses.map(ctoBotIdFor));
  // Oldest first (`list`): the repository's CTO, whichever address made it.
  const botId = args.registry.list().find((bot) => addressIds.has(bot.id))?.id ?? args.registry.canonicalId(ownId);
  // Either tombstone is final, at any address: a deleted CTO is never made again.
  if (!args.registry.get(botId) && [botId, ...addressIds].some((id) => args.registry.isDeleted(id))) return { outcome: "deleted", botId };
  if (!args.registry.get(botId) && args.keys && !args.keys.aliasesKnown && args.waitForAddresses) {
    return { outcome: "unavailable", botId, reason: "addresses_unknown" };
  }
  const missing = (part: BotRegistryWrite["part"]): boolean =>
    args.registry.readSetting(BOT_SETTING_SCOPE, botSettingKey(part, botId)) === undefined;
  const writes: BotRegistryWrite[] = [];
  if (missing("bot")) {
    let identity: ReturnType<typeof args.identity> = null;
    try {
      identity = args.identity();
    } catch {
      identity = null;
    }
    const record: BotRecord = {
      v: 1,
      id: botId,
      kind: "cto",
      name: migratedCtoName(identity?.name, args.project.displayName),
      look: legacyAvatarToBotLook(identity?.avatar ?? null, botId),
      ...(identity?.personality ? { personality: identity.personality } : {}),
      createdAt: (args.now?.() ?? new Date()).toISOString(),
      createdBy: { kind: "person" },
    };
    writes.push({ part: "bot", botId, value: record });
  }
  if (missing("project")) {
    writes.push({
      part: "project",
      botId,
      value: {
        origin: args.project.origin,
        name: args.project.displayName,
        ...(args.project.origin ? {} : { localDeviceId: args.project.deviceId }),
        ...(addresses.length > 1 ? { addresses: [...addresses].sort() } : {}),
      },
    });
  } else if (addresses.length > 1) {
    // Only ever added: another computer may have proved one this one has not.
    const note = args.registry.get(botId)?.project;
    const known = note?.addresses ?? [];
    if (note && addresses.some((address) => !known.includes(address))) {
      writes.push({ part: "project", botId, value: { ...note, addresses: [...new Set([...known, ...addresses])].sort() } });
    }
  }
  if (missing("home")) {
    const repoScope = accountRepoScopeKey(args.project.origin);
    const legacy = (addresses.length ? addresses : repoScope ? [repoScope] : [])
      .map((scope) => args.registry.readSetting(scope, CTO_HOME_SETTING_KEY))
      .find(isCtoHomeMachineRecord);
    const home = legacy ? ctoHomeRecordToBotHome(legacy) : null;
    const deviceId = args.thisMachine?.deviceId?.trim() || null;
    if (home) {
      writes.push({ part: "home", botId, value: home });
    } else if (deviceId && writes.some((entry) => entry.part === "bot")) {
      let name: string | null = null;
      try {
        name = (await args.thisMachine!.name())?.trim() || null;
      } catch {
        name = null;
      }
      writes.push({
        part: "home",
        botId,
        value: {
          kind: "machine",
          deviceId,
          name: name ?? "This computer",
          hostname: args.thisMachine!.hostname?.trim() || null,
          chosenAt: (args.now?.() ?? new Date()).toISOString(),
        },
      });
    }
  }
  if (!writes.length) return { outcome: "present", botId };
  try {
    await args.registry.write(writes);
  } catch (error) {
    // The account cap (50 live scouts), or a tombstone that arrived meanwhile.
    const message = error instanceof Error ? error.message : String(error);
    args.logger?.warn("bots.migration_rows_refused", { botId, error: message });
    return { outcome: "unavailable", botId, reason: "refused", message };
  }
  args.logger?.info?.("bots.migration_rows_written", { botId, rows: writes.map((entry) => entry.part) });
  return { outcome: "written", botId, rows: writes.map((entry) => entry.part) };
}

/** The shelf and "about you" half (`migrateProjectToScouts`); never throws. */
export function runProjectSkillMigration(args: Parameters<typeof migrateProjectToScouts>[0]): ScoutsMigrationReport | null {
  try {
    return migrateProjectToScouts(args);
  } catch (error) {
    args.logger?.warn("bots.migration_skills_failed", { error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

export type { AboutYouStore };
