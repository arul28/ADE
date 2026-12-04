import type {
  AgentChatListArgs,
  AgentChatSessionSummary,
  OpenProjectBinding,
} from "../../shared/types";
import {
  selectActiveProjectRoot,
  selectActiveProjectStateKey,
  useAppStore,
} from "../state/appStore";
import { registerAccountOwnedCache } from "../state/accountOwnedCaches";

type CacheEntry = {
  value?: AgentChatSessionSummary[];
  promise?: Promise<AgentChatSessionSummary[]>;
  expiresAt: number;
};

const DEFAULT_TTL_MS = 1_500;
const chatSessionListCache = new Map<string, CacheEntry>();

function normalizeArgs(args?: AgentChatListArgs): AgentChatListArgs {
  const normalized: AgentChatListArgs = {};
  if (args?.laneId?.trim()) normalized.laneId = args.laneId.trim();
  if (typeof args?.includeAutomation === "boolean") normalized.includeAutomation = args.includeAutomation;
  if (typeof args?.includeArchived === "boolean") normalized.includeArchived = args.includeArchived;
  if (typeof args?.includeIdentity === "boolean") normalized.includeIdentity = args.includeIdentity;
  return normalized;
}

function cacheKey(args: AgentChatListArgs | undefined, pin: OpenProjectBinding | null): string {
  const normalized = normalizeArgs(args);
  const state = useAppStore.getState();
  return JSON.stringify({
    projectRoot: selectActiveProjectRoot(state),
    projectKey: selectActiveProjectStateKey(state),
    // Each machine's chats are a list of their own.
    machine: pin?.key ?? null,
    laneId: normalized.laneId ?? null,
    includeAutomation: normalized.includeAutomation ?? null,
    includeArchived: normalized.includeArchived ?? null,
    includeIdentity: normalized.includeIdentity ?? null,
  });
}

/** `pin`: the machine whose chats to list. Null: none is online, so the list is empty. */
export async function listAgentChatSessionsCached(
  args: AgentChatListArgs | undefined,
  options: { force?: boolean; ttlMs?: number } | undefined,
  pin: OpenProjectBinding | null,
): Promise<AgentChatSessionSummary[]> {
  if (!pin) return [];
  const key = cacheKey(args, pin);
  const now = Date.now();
  const ttlMs = options?.ttlMs ?? DEFAULT_TTL_MS;
  const cached = chatSessionListCache.get(key);

  if (!options?.force && cached?.value !== undefined && cached.expiresAt > now) {
    return cached.value;
  }
  if (!options?.force && cached?.promise) return cached.promise;

  const normalized = normalizeArgs(args);
  const promise = window.ade.agentChat.list(normalized, pin).then((value) => {
    const current = chatSessionListCache.get(key);
    if (current?.promise === promise) {
      chatSessionListCache.set(key, {
        value,
        expiresAt: Date.now() + ttlMs,
      });
    }
    return value;
  }).catch((error) => {
    const current = chatSessionListCache.get(key);
    if (current?.promise === promise) {
      if (current.value !== undefined) {
        chatSessionListCache.set(key, {
          value: current.value,
          expiresAt: current.expiresAt,
        });
      } else {
        chatSessionListCache.delete(key);
      }
    }
    throw error;
  });

  chatSessionListCache.set(key, {
    ...(cached?.value !== undefined ? { value: cached.value } : {}),
    promise,
    expiresAt: cached?.expiresAt ?? now + ttlMs,
  });
  return promise;
}

export function seedAgentChatSessionListCache(
  args: AgentChatListArgs | undefined,
  pin: OpenProjectBinding | null,
  value: AgentChatSessionSummary[],
  ttlMs = DEFAULT_TTL_MS,
): void {
  if (!pin) return;
  const key = cacheKey(args, pin);
  const existing = chatSessionListCache.get(key);
  if (existing?.promise) return;
  chatSessionListCache.set(key, {
    value,
    expiresAt: Date.now() + ttlMs,
  });
}

export function invalidateAgentChatSessionListCache(scope?: {
  projectRoot?: string | null;
  laneId?: string | null;
}): void {
  if (!scope) {
    chatSessionListCache.clear();
    return;
  }

  const projectRootFilter = scope.projectRoot === undefined ? undefined : scope.projectRoot?.trim() || null;
  const laneIdFilter = scope.laneId === undefined ? undefined : scope.laneId?.trim() || null;
  for (const key of [...chatSessionListCache.keys()]) {
    let parsed: { projectRoot?: string | null; laneId?: string | null };
    try {
      parsed = JSON.parse(key) as { projectRoot?: string | null; laneId?: string | null };
    } catch {
      chatSessionListCache.delete(key);
      continue;
    }
    if (projectRootFilter !== undefined && parsed.projectRoot !== projectRootFilter) continue;
    if (laneIdFilter !== undefined && parsed.laneId !== laneIdFilter) continue;
    chatSessionListCache.delete(key);
  }
}

/** A sign-out or another account: every chat list goes; this computer's own entries go too (the keys mix folders and pins), which costs one extra read. A read on its way writes only into its own entry, so it cannot refill one. */
registerAccountOwnedCache("agentChatSessionListCache", () => chatSessionListCache.clear());
