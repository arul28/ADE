import type {
  AgentChatSlashCommand,
  AgentChatSlashCommandsArgs,
  OpenProjectBinding,
} from "../../shared/types";
import { cacheScopeKey } from "./tabBindingKey";
import { createPendingSeedMap } from "./pendingSeedMap";
import { registerAccountOwnedCache } from "../state/accountOwnedCaches";

type CacheEntry = {
  value?: AgentChatSlashCommand[];
  promise?: Promise<AgentChatSlashCommand[]>;
  expiresAt: number;
};

const DEFAULT_TTL_MS = 5_000;
const slashCommandCache = new Map<string, CacheEntry>();
const pendingSlashCommandSeeds = createPendingSeedMap();

function cacheScope(args: AgentChatSlashCommandsArgs): string {
  const projectRoot = args.projectRoot?.trim() || "__active_project__";
  if (args.sessionId?.trim()) {
    return `project:${projectRoot}:session:${args.sessionId.trim()}`;
  }
  const lane = args.laneId?.trim() || "__no_lane__";
  const provider = args.provider?.trim() || "__no_provider__";
  return `project:${projectRoot}:lane:${lane}:provider:${provider}`;
}

function cacheKey(args: AgentChatSlashCommandsArgs, pin?: OpenProjectBinding | null): string {
  return `binding:${cacheScopeKey(pin) ?? "__active_binding__"}:${cacheScope(args)}`;
}

export function registerPendingAgentChatSlashCommandsSeed(
  args: AgentChatSlashCommandsArgs,
  pin: OpenProjectBinding | null,
  pending: Promise<void>,
): () => void {
  if (!pin) return () => undefined;
  return pendingSlashCommandSeeds.register(cacheKey(args, pin), pending);
}

export async function getAgentChatSlashCommandsCached(
  args: AgentChatSlashCommandsArgs,
  /** `pin`: the chat's machine. Null: none is online, so there are no commands. */
  options: { force?: boolean; ttlMs?: number; pin: OpenProjectBinding | null },
): Promise<AgentChatSlashCommand[]> {
  const pin = options.pin;
  if (!pin) return [];
  const key = cacheKey(args, pin);
  const ttlMs = options?.ttlMs ?? DEFAULT_TTL_MS;
  const readFreshOrInFlight = (): Promise<AgentChatSlashCommand[]> | AgentChatSlashCommand[] | undefined => {
    const entry = slashCommandCache.get(key);
    if (entry?.promise) return entry.promise;
    if (!options?.force && entry?.value !== undefined && entry.expiresAt > Date.now()) {
      return entry.value;
    }
    return undefined;
  };
  const immediate = readFreshOrInFlight();
  if (immediate !== undefined) return immediate;

  if (!options?.force) {
    const pendingSeed = pendingSlashCommandSeeds.get(key);
    if (pendingSeed) {
      await pendingSeed.catch(() => undefined);
      const seeded = readFreshOrInFlight();
      if (seeded !== undefined) return seeded;
    }
  }
  const cached = slashCommandCache.get(key);

  const promise = window.ade.agentChat.slashCommands(args, pin).then((value) => {
    const current = slashCommandCache.get(key);
    if (current?.promise === promise) {
      slashCommandCache.set(key, {
        value,
        expiresAt: Date.now() + ttlMs,
      });
    }
    return value;
  }).catch((error) => {
    const current = slashCommandCache.get(key);
    if (current?.promise === promise) slashCommandCache.delete(key);
    throw error;
  });

  slashCommandCache.set(key, {
    // The last list stays readable (`peekAgentChatSlashCommandsCache`) while
    // the new one is read.
    value: cached?.value,
    promise,
    expiresAt: Date.now() + ttlMs,
  });
  return promise;
}

/**
 * The last list read for this scope, even an expired one, or undefined. A
 * chat switch shows it at once while the new read is in flight.
 */
export function peekAgentChatSlashCommandsCache(
  args: AgentChatSlashCommandsArgs,
  pin?: OpenProjectBinding | null,
): AgentChatSlashCommand[] | undefined {
  return slashCommandCache.get(cacheKey(args, pin))?.value;
}

export function seedAgentChatSlashCommandsCache(
  args: AgentChatSlashCommandsArgs,
  pin: OpenProjectBinding | null,
  value: AgentChatSlashCommand[],
  ttlMs = DEFAULT_TTL_MS,
): void {
  if (!pin) return;
  const key = cacheKey(args, pin);
  const existing = slashCommandCache.get(key);
  if (existing?.promise) return;
  slashCommandCache.set(key, {
    value,
    expiresAt: Date.now() + ttlMs,
  });
}

export function invalidateAgentChatSlashCommandsCache(args?: AgentChatSlashCommandsArgs): void {
  if (!args) {
    slashCommandCache.clear();
    return;
  }
  const suffix = `:${cacheScope(args)}`;
  for (const key of slashCommandCache.keys()) {
    if (key.endsWith(suffix)) slashCommandCache.delete(key);
  }
}

/** A sign-out or another account: every slash-command list goes; this computer's own entries go too (the keys mix folders and pins), which costs one extra read. A read on its way writes only into its own entry, so it cannot refill one. */
registerAccountOwnedCache("agentChatSlashCommandsCache", () => {
  slashCommandCache.clear();
  pendingSlashCommandSeeds.clear();
});
