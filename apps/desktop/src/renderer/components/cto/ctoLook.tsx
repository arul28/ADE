import React, { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import { DEFAULT_CTO_AVATAR_LOOK, type CtoAvatarLook } from "../../../shared/types/cto";
import type { BotLook } from "../../../shared/types/bots";
import { isBotAnimal, isBotColorId, isBotSkinId } from "../../../shared/types/bots";
import { normalizeCtoAvatarLook } from "../../../shared/ctoAvatarLook";
import { isWebClientMode } from "../../lib/webClientMode";
import { registerAccountOwnedCache } from "../../state/accountOwnedCaches";

/**
 * The CTO's look, where the page is not.
 *
 * Two readers sit outside the CTO page's own state: the calm chat rows inside
 * the CTO thread (the working line draws the avatar), which get it from the
 * context the page provides, and the project sidebar's CTO entry, which reads
 * the last look the page saw for that project. The sidebar copy is kept in
 * localStorage so the entry wears the person's look from the first frame
 * after a restart, without a CTO read of its own.
 *
 * A CTO carried over to a scout has an animal look (`BotLook`, from the
 * account's scout registry); it wins over the old shape look wherever both
 * are known. The animal part of the sidebar copy is account data: dropped on
 * a change of account, and kept in memory only on the hosted web client.
 */

/** What a CTO avatar draws: a scout's animal, or the old shape kit while it has none. */
export type CtoDrawnLook = CtoAvatarLook | BotLook;

export function isBotLook(look: CtoDrawnLook | null | undefined): look is BotLook {
  return Boolean(look) && "animal" in (look as object);
}

/** Where the CTO's home is, as its avatar needs it: a cloud home never looks asleep. */
export type CtoAvatarHome = { cloudHome: boolean; homeOffline: boolean };
const DEFAULT_HOME: CtoAvatarHome = { cloudHome: false, homeOffline: false };

const CtoLookContext = createContext<CtoDrawnLook | null>(null);
const CtoAvatarHomeContext = createContext<CtoAvatarHome>(DEFAULT_HOME);

export function CtoLookProvider({
  look,
  botLook,
  cloudHome = false,
  homeOffline = false,
  children,
}: {
  look: CtoAvatarLook;
  /** The scout's animal look, once the CTO has one; drawn instead of `look`. */
  botLook?: BotLook | null;
  cloudHome?: boolean;
  homeOffline?: boolean;
  children: React.ReactNode;
}) {
  const home = useMemo(() => ({ cloudHome, homeOffline }), [cloudHome, homeOffline]);
  return (
    <CtoAvatarHomeContext.Provider value={home}>
      <CtoLookContext.Provider value={botLook ?? look}>{children}</CtoLookContext.Provider>
    </CtoAvatarHomeContext.Provider>
  );
}

/** Inside the CTO page: the CTO's look (its animal when it has one). Anywhere else: the default look. */
export function useCtoLook(): CtoDrawnLook {
  return useContext(CtoLookContext) ?? DEFAULT_CTO_AVATAR_LOOK;
}

/** Inside the CTO page: whether its home is DAEX Cloud and whether it is unreachable. */
export function useCtoAvatarHome(): CtoAvatarHome {
  return useContext(CtoAvatarHomeContext);
}

const STORAGE_KEY = "ade.cto.lookByProject.v1";
type Remembered = CtoAvatarLook & { bot?: BotLook };
const listeners = new Set<() => void>();
let cache: Record<string, Remembered> | null = null;
/** The animal looks on the hosted web client, never written to storage there. */
const memoryBotLooks = new Map<string, BotLook>();

function readAll(): Record<string, Remembered> {
  if (cache) return cache;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    cache = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, Remembered>) : {};
  } catch {
    cache = {};
  }
  return cache;
}

function writeAll(next: Record<string, Remembered>): void {
  cache = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
  } catch {
    // Storage full or blocked: the in-memory copy still serves this session.
  }
  for (const listener of listeners) listener();
}

function validBotLook(value: unknown): BotLook | null {
  const look = value as Partial<BotLook> | null | undefined;
  if (!look || !isBotAnimal(look.animal) || !isBotColorId(look.color)) return null;
  return { animal: look.animal, color: look.color, ...(isBotSkinId(look.skin) ? { skin: look.skin } : {}) };
}

function sameBotLook(a: BotLook | null | undefined, b: BotLook | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.animal === b.animal && a.color === b.color && (a.skin ?? "natural") === (b.skin ?? "natural");
}

function sameLook(a: Remembered | undefined, b: CtoAvatarLook, bot: BotLook | null): boolean {
  return Boolean(a)
    && a!.shape === b.shape && a!.color === b.color && a!.eyes === b.eyes && a!.energy === b.energy
    && sameBotLook(a!.bot, bot);
}

registerAccountOwnedCache("ctoRememberedBotLooks", () => {
  memoryBotLooks.clear();
  const all = readAll();
  if (!Object.values(all).some((entry) => entry.bot)) {
    for (const listener of listeners) listener();
    return;
  }
  writeAll(Object.fromEntries(Object.entries(all).map(([key, entry]) => {
    const { bot: _bot, ...rest } = entry;
    return [key, rest];
  })));
});

/** Called by the CTO page whenever its identity or its scout look loads or changes. */
export function rememberCtoLook(scopeKey: string | null | undefined, look: CtoAvatarLook | null | undefined, botLook?: BotLook | null): void {
  if (!scopeKey) return;
  // Canonical (lower-case colour), so the field-by-field compare below is exact.
  const next = normalizeCtoAvatarLook(look) ?? DEFAULT_CTO_AVATAR_LOOK;
  const bot = validBotLook(botLook);
  const webClient = isWebClientMode();
  if (webClient) {
    const held = memoryBotLooks.get(scopeKey);
    if (bot) memoryBotLooks.set(scopeKey, bot);
    else memoryBotLooks.delete(scopeKey);
    if (!sameBotLook(held, bot)) {
      for (const listener of listeners) listener();
    }
  }
  const stored = webClient ? null : bot;
  const all = readAll();
  if (sameLook(all[scopeKey], next, stored)) return;
  writeAll({ ...all, [scopeKey]: stored ? { ...next, bot: stored } : next });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function rememberedFor(scopeKey: string | null | undefined): CtoDrawnLook {
  if (!scopeKey) return DEFAULT_CTO_AVATAR_LOOK;
  const entry = readAll()[scopeKey];
  const bot = memoryBotLooks.get(scopeKey) ?? validBotLook(entry?.bot);
  if (bot) return botLookCache(scopeKey, bot);
  return entry ?? DEFAULT_CTO_AVATAR_LOOK;
}

// The same object for the same look, so `useSyncExternalStore` sees no change.
const botLookObjects = new Map<string, BotLook>();
function botLookCache(scopeKey: string, look: BotLook): BotLook {
  const held = botLookObjects.get(scopeKey);
  if (held && sameBotLook(held, look)) return held;
  botLookObjects.set(scopeKey, look);
  return look;
}

/** The last look the CTO page saw for this project (its animal when it had one), or the default. */
export function useRememberedCtoLook(scopeKey: string | null | undefined): CtoDrawnLook {
  return useSyncExternalStore(subscribe, () => rememberedFor(scopeKey));
}

/**
 * The CTO page's accent for a look. An animal look's colour is shown nowhere
 * (owner, 2026-12-03): it takes the CTO page's neutral default.
 */
export function ctoLookAccent(look: CtoDrawnLook): string {
  return isBotLook(look) ? BOT_PAGE_ACCENT : look.color;
}

/** The accent (ambient glow, active marks) of every scout's page: the CTO page's neutral default. */
export const BOT_PAGE_ACCENT = DEFAULT_CTO_AVATAR_LOOK.color;
