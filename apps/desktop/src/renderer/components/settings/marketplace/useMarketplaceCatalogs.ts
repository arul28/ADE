import { useEffect, useState } from "react";
import { registerAccountOwnedCache } from "../../../state/accountOwnedCaches";
import type { MarketplaceBridge, MarketplaceBrowse, MarketplaceInputSource } from "../../../../shared/marketplace";

export function sourceKey(source: MarketplaceInputSource) {
  return JSON.stringify([source.url, source.ref ?? "HEAD", source.folder ?? "", !!source.privateGithub]);
}

type CatalogRead = { catalog: MarketplaceBrowse; error?: never } | { error: string; catalog?: never };

const catalogReads = new Map<string, { expires: number; read: Promise<CatalogRead> }>();
registerAccountOwnedCache("marketplaceCatalogs", () => catalogReads.clear());

function cacheRead(key: string, read: Promise<CatalogRead>) {
  catalogReads.delete(key);
  if (catalogReads.size >= 16) catalogReads.delete(catalogReads.keys().next().value!);
  catalogReads.set(key, { read, expires: Date.now() + 5 * 60_000 });
}

/** Catalogs may be shared across project tabs of the same account. Approval always reads fresh content. */
export function useMarketplaceCatalogs(request: MarketplaceBridge | undefined, sources: MarketplaceInputSource[], owner: string) {
  const [results, setResults] = useState<Record<string, CatalogRead>>({});
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!request) return;
    let active = true;
    let index = 0;
    async function worker() {
      while (active && index < sources.length) {
        const source = sources[index++];
        const key = sourceKey(source);
        const ownedKey = JSON.stringify([owner, key]);
        const cached = catalogReads.get(ownedKey);
        let read = cached && cached.expires > Date.now() ? cached.read : undefined;
        if (!read) {
          read = request!({ action: "browse", source }).then((result): CatalogRead => {
            if (result.action !== "browse") throw new Error("Unexpected catalog response.");
            return { catalog: result.catalog };
          }).catch((cause): CatalogRead => ({ error: cause instanceof Error ? cause.message : "Couldn’t load this source." }));
          cacheRead(ownedKey, read);
        }
        const value = await read;
        if (active) setResults((previous) => previous[key] === value ? previous : { ...previous, [key]: value });
      }
    }
    void worker();
    void worker();
    return () => { active = false; };
  }, [request, sources, revision, owner]);
  function refresh(source: MarketplaceInputSource) {
    const key = sourceKey(source);
    catalogReads.delete(JSON.stringify([owner, key]));
    setResults((previous) => {
      const next = { ...previous };
      delete next[key];
      return next;
    });
    setRevision((value) => value + 1);
  }
  function remember(catalog: MarketplaceBrowse) {
    cacheRead(JSON.stringify([owner, sourceKey(catalog.source)]), Promise.resolve({ catalog }));
  }
  return { results, refresh, remember };
}
