import { useEffect, useRef, useState } from "react";
import type { MarketplaceBridge, MarketplaceBrowse, MarketplaceInputSource } from "../../../../shared/marketplace";

export function sourceKey(source: MarketplaceInputSource) {
  return JSON.stringify([source.url, source.ref ?? "HEAD", source.folder ?? "", !!source.privateGithub]);
}

type CatalogRead = { catalog: MarketplaceBrowse; error?: never } | { error: string; catalog?: never };

/** Reads on entry to Marketplace. Keep results in this account/project's mounted page only. */
export function useMarketplaceCatalogs(request: MarketplaceBridge | undefined, sources: MarketplaceInputSource[]) {
  const cache = useRef(new Map<string, Promise<CatalogRead>>());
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
        let read = cache.current.get(key);
        if (!read) {
          read = request!({ action: "browse", source }).then((result): CatalogRead => {
            if (result.action !== "browse") throw new Error("Unexpected catalog response.");
            return { catalog: result.catalog };
          }).catch((cause): CatalogRead => ({ error: cause instanceof Error ? cause.message : "Couldn’t load this source." }));
          cache.current.set(key, read);
        }
        const value = await read;
        if (active) setResults((previous) => previous[key] === value ? previous : { ...previous, [key]: value });
      }
    }
    void worker();
    void worker();
    return () => { active = false; };
  }, [request, sources, revision]);
  function refresh(source: MarketplaceInputSource) {
    const key = sourceKey(source);
    cache.current.delete(key);
    setResults((previous) => {
      const next = { ...previous };
      delete next[key];
      return next;
    });
    setRevision((value) => value + 1);
  }
  function remember(catalog: MarketplaceBrowse) {
    cache.current.set(sourceKey(catalog.source), Promise.resolve({ catalog }));
  }
  return { results, refresh, remember };
}
