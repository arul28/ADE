/**
 * DAEX Scouts (`bot` in code): a DAEX Cloud computer made for one scout
 * (`kind: "bot"` launch, `CLOUD_BOT_HOME_ENV`).
 *
 * Once per scout per computer, as soon as the account's registry has the
 * scout (it may arrive a moment after the brain starts; heard from the
 * registry's own change signal, no timer):
 *
 * 1. The scout's home row names this computer (`bots.home.<id>`: its
 *    instance id, device id and machine key). The launch wrote a pending
 *    cloud row with none of them; asks waiting on other machines go out once
 *    they read this one.
 * 2. The bots scope hosts the scout (its services and its one chat).
 * 3. Its account copy is adopted: memory, routines and the chat's tail from
 *    the copy its last home wrote, so a relaunched computer carries on.
 *
 * A marker file keeps a restart from moving the home back after the person
 * moved the scout elsewhere: the adoption happens once.
 */
import fs from "node:fs";
import path from "node:path";
import { CLOUD_BOT_HOME_ENV } from "../../../../account-directory/src/cloud/contract";
import { BRAND } from "../../../../desktop/src/shared/brand";
import { isBotId, type BotHome, type BotId } from "../../../../desktop/src/shared/types/bots";
import type { BotRegistryStore } from "./botRegistryStore";
import type { BotsScope } from "./botScope";

type Logger = {
  info: (event: string, meta?: Record<string, unknown>) => void;
  warn: (event: string, meta?: Record<string, unknown>) => void;
};

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The scout this cloud computer was made for, or null. */
export function cloudBotHomeId(env: NodeJS.ProcessEnv = process.env): BotId | null {
  const value = env[CLOUD_BOT_HOME_ENV]?.trim() ?? "";
  return isBotId(value) ? value : null;
}

export function startCloudBotHome(deps: {
  botId: BotId;
  registry: BotRegistryStore;
  botsScope: Pick<BotsScope, "hostScout">;
  cloudInstanceId: string;
  localDeviceId: () => string | null;
  localMachineKey: () => string | null;
  /** `<ADE home>/bots`: the marker lives here. */
  stateDir: string;
  logger: Logger;
  now?: () => Date;
}): () => void {
  const { botId, registry, logger } = deps;
  const marker = path.join(deps.stateDir, `cloud-home-${botId}.json`);
  let done = fs.existsSync(marker);
  let running = false;
  let disposed = false;
  let stop: (() => void) | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryCount = 0;
  let rerunPending = false;
  const MAX_BOOT_RETRIES = 30;

  const stopRetry = (): void => {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleRetry = (): void => {
    if (done || disposed || retryTimer || retryCount >= MAX_BOOT_RETRIES) return;
    retryCount += 1;
    // Fast initial pull on a brand-new cloud VM (1s, then 2s) so we claim the
    // scout immediately instead of waiting for the 30s periodic settings sync.
    const delayMs = retryCount === 1 ? 1_000 : 2_000;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (done || disposed) return;
      void (typeof registry.synced === "function" ? registry.synced().catch(() => false) : Promise.resolve(false))
        .finally(() => void attempt());
    }, delayMs);
    retryTimer.unref?.();
  };

  const homeIsThis = (home: BotHome | null): boolean =>
    home?.kind === "cloud"
    && home.instanceId === deps.cloudInstanceId
    && home.deviceId === deps.localDeviceId()
    && home.machineKey === deps.localMachineKey();

  const attempt = async (): Promise<void> => {
    if (done || disposed) return;
    if (running) {
      rerunPending = true;
      return;
    }
    if (!registry.available()) return;
    if (registry.isDeleted(botId)) {
      done = true;
      logger.info("bots.cloud_home_deleted", { botId });
      return;
    }
    const bot = registry.get(botId);
    const deviceId = deps.localDeviceId();
    const machineKey = deps.localMachineKey();
    // Not synced yet, or this computer has no ids yet: trigger a fast sync and retry.
    if (!bot || !deviceId || !machineKey) {
      scheduleRetry();
      return;
    }
    // Never steal a scout back if the person already moved it elsewhere (to one
    // of their own computers or another cloud computer) while this computer booted.
    const canClaimHome = !bot.home
      || (bot.home.kind === "cloud" && (bot.home.instanceId == null || bot.home.instanceId === deps.cloudInstanceId));
    if (!canClaimHome) {
      fs.mkdirSync(deps.stateDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(
        marker,
        JSON.stringify({ botId, instanceId: deps.cloudInstanceId, skipped: "moved_away", at: new Date().toISOString() }),
        { mode: 0o600 },
      );
      done = true;
      stop?.();
      stop = null;
      logger.info("bots.cloud_home_skipped_moved", { botId, currentHomeKind: bot.home?.kind ?? null });
      return;
    }
    running = true;
    try {
      let claimedHome: BotHome = bot.home!;
      if (!homeIsThis(bot.home)) {
        claimedHome = {
          kind: "cloud",
          instanceId: deps.cloudInstanceId,
          deviceId,
          machineKey,
          name: BRAND.CLOUD_NAME,
          chosenAt: (deps.now?.() ?? new Date()).toISOString(),
        };
        await registry.write([{ part: "home", botId, value: claimedHome }]);
      }
      const { set } = await deps.botsScope.hostScout(botId);
      let adoptFailed = false;
      const adopted = await set.accountCopy?.adopt({ home: claimedHome }).catch((error: unknown) => {
        adoptFailed = true;
        logger.warn("bots.cloud_home_adopt_failed", { botId, error: errorText(error) });
        return null;
      });
      if (!adoptFailed) {
        fs.mkdirSync(deps.stateDir, { recursive: true, mode: 0o700 });
        fs.writeFileSync(marker, JSON.stringify({ botId, instanceId: deps.cloudInstanceId, at: new Date().toISOString() }), { mode: 0o600 });
        done = true;
        stopRetry();
        stop?.();
        stop = null;
      } else {
        scheduleRetry();
      }
      logger.info("bots.cloud_home_adopted", { botId, restored: adopted?.restored ?? false, adoptFailed });
    } catch (error) {
      logger.warn("bots.cloud_home_failed", { botId, error: errorText(error) });
      scheduleRetry();
    } finally {
      running = false;
      if (rerunPending && !done && !disposed) {
        rerunPending = false;
        void attempt();
      }
    }
  };

  if (!done) {
    stop = registry.onChange(() => void attempt());
    void attempt();
    if (typeof registry.synced === "function") {
      void registry.synced().catch(() => false).finally(() => void attempt());
    }
  }
  return () => {
    disposed = true;
    stopRetry();
    stop?.();
    stop = null;
  };
}
