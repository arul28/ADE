/**
 * `window.ade.bots` for the hosted web client: DAEX Scouts (`bot` in code).
 *
 * The same shape and rules as the desktop's (`preload/global.d.ts`):
 * - `list` and `registryWrite` are account data: the scope-`all` `bots.*`
 *   account settings rows, read and written through the push relay with this
 *   browser's own account token. No pin, no computer woken.
 * - `call(req, target)` goes to the scout's home and nowhere else. It runs the
 *   desktop's own router (`main/services/bots/botCallRouter.ts`), so the two
 *   cannot drift: a connected machine gets the sync command `bots.call`; a
 *   DAEX Cloud home that rests takes a plain-text send through the account's
 *   queue (`BotQueuedSend`) and is woken for anything else; one of the
 *   person's own computers that is off answers "<name> is offline". Reads a
 *   resting scout's screens need come from the account instead
 *   (`adeCloud.accountCall({ call: "botCopy" })`, the saved-chat reads).
 * - `onEvent` hears `{ kind: "registry" }` from the account settings change
 *   notices this page already gets (its own writes, a project opening). No
 *   poll, no timer.
 *
 * Nothing of a scout is kept anywhere but memory (CLAUDE.md, "Built for
 * remote machines" rule 5): every list is a fresh read, so a sign-out or an
 * account change leaves nothing behind.
 */

import { BRAND } from "../../../shared/brand";
import { BOT_SETTING_SCOPE, parseBotRows } from "../../../shared/botRegistry";
import { AdeExpectedError } from "../../../shared/expectedError";
import { THIS_MACHINE_ID } from "../../../shared/machineIdentity";
import { newClientSendId } from "../../../shared/adeCloud/chatQueue";
import type { AccountSettingsResult } from "../../../shared/types/accountSettings";
import type { BotEvent, BotMachineTarget, BotRegistryParse, BotRegistryWrite, BotsCallRequest } from "../../../shared/types/bots";
// Pure modules (shared imports only) that the desktop's main process runs too.
// The coordinator moves both to `shared/` in the quality pass.
import { createBotCallRouter, readBotsCallRequest, type BotCallRouterDeps, type BotQueueAnswer } from "../../../main/services/bots/botCallRouter";
import {
  botRegistryRowsOf,
  botRegistryWriteNeedsRegistry,
  planBotRegistryWrite,
  readBotRegistryWrite,
} from "../../../main/services/bots/botRegistryWrites";

type AccountSettingsApi = Pick<NonNullable<Window["ade"]["accountSettings"]>, "list" | "set" | "onChanged">;

export type WebBotsRegistryDeps = {
  /** The account settings store on the relay (`createAccountSettingsNamespace`). */
  settings: AccountSettingsApi;
  /** Whether this browser has an account session. */
  signedIn: () => boolean;
};

/**
 * How this tab reaches the account's machines (the federated adapter's
 * manager): the router's inputs, minus the ones a browser has no use for (it
 * has no machine of its own, so no local brain and no local machine key).
 */
export type WebBotRouting = Omit<BotCallRouterDeps, "localMachineKey" | "callLocal" | "newMessageId" | "pairMachineKey" | "queueCloudSend"> & {
  /** Pairs and connects an account machine this tab never saved (waking a resting cloud computer); its target id, or null. */
  pairMachineKey: (machineKey: string) => Promise<string | null>;
  /** The account queue's send for a cloud chat (`POST /cloud/chats/:m/:c/messages`). */
  queueCloudSend: (args: { machineKey: string; chatId: string; messageId: string; text: string }) => Promise<BotQueueAnswer>;
};

const signedOutAnswer = (): AccountSettingsResult<never> => ({
  ok: false,
  unavailable: true,
  message: `Sign in to ${BRAND.NAME} to see your ${BRAND.BOTS_NOUN}.`,
});

const unreadAnswer = (): AccountSettingsResult<never> => ({
  ok: false,
  unavailable: true,
  message: `Your ${BRAND.BOTS_NOUN} didn't load. Try again.`,
});

/**
 * `routing` is null on a single machine's adapter: there a call is refused,
 * since only the federated adapter can pick the scout's machine.
 */
export function createWebBotsNamespace(
  registry: WebBotsRegistryDeps,
  routing: WebBotRouting | null,
): Window["ade"]["bots"] {
  const router = routing
    ? createBotCallRouter({
        ...routing,
        localMachineKey: () => null,
        callLocal: null,
        pairMachineKey: () => routing.pairMachineKey,
        queueCloudSend: () => routing.queueCloudSend,
        newMessageId: newClientSendId,
      })
    : null;

  const listeners = new Set<(event: BotEvent) => void>();
  let offSettings: (() => void) | null = null;
  let eventQueued = false;
  /** Writes of this page in flight: their per-row notices wait for the write's own one. */
  let writing = 0;
  // One notice per change: a write of several rows reports each row.
  const emitRegistry = () => {
    if (eventQueued) return;
    eventQueued = true;
    queueMicrotask(() => {
      eventQueued = false;
      for (const listener of [...listeners]) {
        try {
          listener({ kind: "registry" });
        } catch {
          // One listener's failure is its own.
        }
      }
    });
  };

  const list = async (): Promise<AccountSettingsResult<BotRegistryParse>> => {
    if (!registry.signedIn()) return signedOutAnswer();
    try {
      const rows = await registry.settings.list({ scope: BOT_SETTING_SCOPE });
      if (!rows.ok) return registry.signedIn() ? rows : signedOutAnswer();
      return { ok: true, value: parseBotRows(botRegistryRowsOf(rows.value)) };
    } catch (error) {
      console.warn("[ade-web] scouts registry read failed", error instanceof Error ? error.message : "");
      return unreadAnswer();
    }
  };

  return {
    list,
    registryWrite: async (raw: BotRegistryWrite): Promise<AccountSettingsResult<true>> => {
      // The desktop's checks (`botRegistryWrites.ts`); a bad write throws a plain sentence there too.
      const write = readBotRegistryWrite(raw);
      if (!registry.signedIn()) return signedOutAnswer();
      let current: BotRegistryParse | null = null;
      if (botRegistryWriteNeedsRegistry(write)) {
        const read = await list();
        if (!read.ok) return read;
        current = read.value;
      }
      // In order: a delete's tombstone lands before its record.
      const rows = planBotRegistryWrite(write, current);
      writing += 1;
      try {
        for (const row of rows) {
          const result = await registry.settings.set({ scope: row.scope, key: row.key, value: row.value });
          if (!result.ok) return result;
        }
      } finally {
        writing -= 1;
        // A write that stopped partway changed rows too: screens read again either way.
        emitRegistry();
      }
      return { ok: true, value: true };
    },
    call: async <T = unknown>(request: BotsCallRequest, target: BotMachineTarget): Promise<T> => {
      const req = readBotsCallRequest(request);
      const machineId = typeof target?.machineId === "string" ? target.machineId.trim() : "";
      if (machineId === THIS_MACHINE_ID) {
        // A browser has no computer of its own; this id never names a scout's home here.
        throw new AdeExpectedError(
          `This browser isn't one of your computers, so it can't be this ${BRAND.BOT_NOUN}'s home. Open it from ${BRAND.BOTS_TAB_LABEL}, where its home is named.`,
          "user",
        );
      }
      if (!router) {
        throw new AdeExpectedError(`This window can't reach the computer this ${BRAND.BOT_NOUN} lives on.`, "environment");
      }
      return await router.call(req, target) as T;
    },
    onEvent: (cb: (event: BotEvent) => void) => {
      listeners.add(cb);
      offSettings ??= registry.settings.onChanged?.(() => {
        if (writing === 0) emitRegistry();
      }) ?? null;
      return () => {
        listeners.delete(cb);
        if (listeners.size === 0 && offSettings) {
          offSettings();
          offSettings = null;
        }
      };
    },
  };
}
