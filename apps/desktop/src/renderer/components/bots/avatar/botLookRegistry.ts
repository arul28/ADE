import { useEffect, useSyncExternalStore } from "react";
import { ctoBotIdFor, ctoBotScopeFor } from "../../../../shared/botRegistry";
import type { BotId, BotLook, BotRecord, BotSummary } from "../../../../shared/types/bots";
import { registerAccountOwnedCache } from "../../../state/accountOwnedCaches";
import { accountReadStamp, isAccountReadCurrent } from "../../../state/accountScopedStorage";

/**
 * The account's scouts as the avatar needs them: each one's record (look,
 * name), read once through `window.ade.bots.list()` and again on a registry
 * event (debounced), never on a timer.
 *
 * Account data: dropped on a sign-out or a change of account
 * (`registerAccountOwnedCache`), and an answer read under the previous
 * account is thrown away. Memory only, so nothing is saved on the hosted web
 * client either. Until the preload has `bots` (older builds) every lookup is
 * null and callers keep the old CTO look.
 *
 * The Scouts tab's own store can replace this module; the hooks are the seam.
 */

let records = new Map<BotId, BotSummary>();
let loaded = false;
let inFlight: Promise<void> | null = null;
let subscribed = false;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let version = 0;
const listeners = new Set<() => void>();

const REFRESH_DEBOUNCE_MS = 300;

function emit(): void {
  version += 1;
  for (const listener of listeners) listener();
}

async function read(): Promise<void> {
  const api = typeof window === "undefined" ? undefined : window.ade?.bots;
  if (!api) return;
  const stamp = accountReadStamp();
  try {
    const result = await api.list();
    if (!isAccountReadCurrent(stamp) || !result.ok) return;
    records = new Map(result.value.bots.map((bot) => [bot.id, bot]));
    loaded = true;
    emit();
  } catch {
    // Unreachable account store: keep what is shown; the next event reads again.
  }
}

function ensureLoaded(): void {
  const api = typeof window === "undefined" ? undefined : window.ade?.bots;
  if (!api) return;
  if (!subscribed) {
    subscribed = true;
    api.onEvent((event) => {
      if (event.kind !== "registry") return;
      if (refreshTimer != null) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        void read();
      }, REFRESH_DEBOUNCE_MS);
    });
  }
  if (loaded || inFlight) return;
  inFlight = read().finally(() => {
    inFlight = null;
  });
}

registerAccountOwnedCache("botLookRegistry", () => {
  records = new Map();
  loaded = false;
  emit();
});

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Put a record the app just wrote, so the look changes before the event's read lands. */
export function noteBotRecord(bot: BotSummary): void {
  records = new Map(records).set(bot.id, bot);
  emit();
}

/** One scout's record, or null (not known, deleted, or no registry on this build). */
export function useBotRecord(botId: BotId | null | undefined): BotSummary | null {
  useEffect(() => {
    if (botId) ensureLoaded();
  }, [botId]);
  useSyncExternalStore(subscribe, () => version, () => version);
  return botId ? records.get(botId) ?? null : null;
}

/** A project's CTO scout id from its git origin, or null for a project with none. */
const ctoIdByOrigin = new Map<string, BotId | null>();

export function ctoBotIdForOrigin(origin: string | null | undefined): BotId | null {
  if (!origin) return null;
  // A hash per render of a busy page adds up; the answer never changes.
  if (!ctoIdByOrigin.has(origin)) {
    const scope = ctoBotScopeFor({ origin });
    ctoIdByOrigin.set(origin, scope ? ctoBotIdFor(scope) : null);
  }
  return ctoIdByOrigin.get(origin) ?? null;
}

/** The look of a project's CTO scout, or null while it has none (not carried over yet). */
export function useCtoBot(origin: string | null | undefined): BotSummary | null {
  return useBotRecord(ctoBotIdForOrigin(origin));
}

/**
 * Saves a scout's look in its registry record (`bots.bot.<id>`, any client
 * may write it). Shown at once; the registry event confirms it. A failed
 * write puts the old record back and throws.
 */
export async function writeBotLook(bot: BotSummary, look: BotLook): Promise<void> {
  const api = window.ade?.bots;
  if (!api) throw new Error("This build cannot save a look yet.");
  const record: BotRecord = {
    v: 1,
    id: bot.id,
    kind: bot.kind,
    name: bot.name,
    look,
    ...(bot.personality ? { personality: bot.personality } : {}),
    createdAt: bot.createdAt,
    createdBy: bot.createdBy,
    deletedAt: bot.deletedAt ?? null,
  };
  noteBotRecord({ ...bot, look });
  const result = await api.registryWrite({ part: "bot", botId: bot.id, value: record });
  if (!result.ok) {
    noteBotRecord(bot);
    throw new Error(result.message);
  }
}

export function botLookKey(look: BotLook | null | undefined): string {
  return look ? `${look.animal}:${look.color}` : "";
}
