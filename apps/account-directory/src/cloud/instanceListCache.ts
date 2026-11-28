import type { CloudInstance } from "./contract";
import type { InstanceListKeep } from "./provider";
import { cloudEnvironmentOf, logCloud, type CloudEnv } from "./store";

/**
 * Agent 37's instance list for `GET /cloud/instances`, kept a few seconds in
 * this colo's Cache API: every open dashboard and machine list polls it, and
 * the provider answers the whole workspace each time. A named cache under a
 * host nobody can request, so no incoming request can read it.
 *
 * Only Agent 37's part is kept. A Mac is read from this Worker's own rows on
 * every read (`computerProvider.ts`), so a Mac adopted a moment ago is never
 * missing. The key names this server's environment and the provider: the
 * production and development Workers answer on one workers.dev subdomain and
 * may share this cache, and each must only ever read a list it wrote.
 *
 * `fresh` skips the cache: the caller passes it when the account's rows
 * changed inside the cache's lifetime (a create, a reservation in flight, a
 * start or a sleep this Worker recorded), so the read that follows a create
 * always sees the new computer. Outside Workers (tests) there is no cache.
 */

const CACHE_NAME = "ade-cloud-provider";
const cacheUrl = (env: Pick<CloudEnv, "CLOUD_ENVIRONMENT">): string =>
  `https://ade-cloud-cache.invalid/provider/${encodeURIComponent(cloudEnvironmentOf(env))}/agent37/instances-v2`;
/** How long a list is kept, in seconds. */
export const INSTANCE_LIST_TTL_S = 5;

const errorName = (error: unknown): string => (error instanceof Error ? error.name : "unknown");

async function openCache(): Promise<Cache | null> {
  if (typeof caches === "undefined") return null;
  return caches.open(CACHE_NAME).catch((error: unknown) => {
    logCloud("cloud.instance_list_cache_open_failed", { message: errorName(error) });
    return null;
  });
}

/** How `GET /cloud/instances` keeps Agent 37's list (`CloudProvider.listInstances`). A failed read throws and keeps nothing. */
export function keepInstanceList(env: Pick<CloudEnv, "CLOUD_ENVIRONMENT">, fresh: boolean): InstanceListKeep {
  const url = cacheUrl(env);
  return async (read) => {
    const cache = await openCache();
    if (cache && !fresh) {
      const hit = await cache.match(url).catch((error: unknown) => {
        logCloud("cloud.instance_list_cache_read_failed", { message: errorName(error) });
        return undefined;
      });
      if (hit) {
        const list = await hit.json().catch((error: unknown) => {
          logCloud("cloud.instance_list_cache_unreadable", { message: errorName(error) });
          return null;
        }) as CloudInstance[] | null;
        if (Array.isArray(list)) return list;
      }
    }
    const list = await read();
    if (cache) {
      await cache.put(url, new Response(JSON.stringify(list), {
        headers: { "content-type": "application/json", "cache-control": `max-age=${INSTANCE_LIST_TTL_S}` },
      })).catch((error: unknown) => {
        logCloud("cloud.instance_list_cache_put_failed", { message: errorName(error) });
      });
    }
    return list;
  };
}
