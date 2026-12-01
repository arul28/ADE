import type { OpenProjectBinding } from "../../../../shared/types";
import React from "react";
import type {
  GitHubPrListFilters,
  GitHubPrListItem,
  GitHubPrSearchState,
  SearchGitHubPrsError,
  SearchGitHubPrsResult,
} from "../../../../shared/types";
import { githubPrListFiltersKey } from "../../../../shared/githubPrSearch";
import { setBounded } from "../../../../shared/boundedMap";
import { plainErrorText } from "../../../lib/plainError";
import { BRAND } from "../../../../shared/brand";
import { PRODUCT_NAME_PATTERN } from "../../../../shared/brandNames";
import { registerAccountOwnedCache } from "../../../state/accountOwnedCaches";

/** Typing pause before the list asks GitHub. */
export const GITHUB_PR_SEARCH_DEBOUNCE_MS = 300;
/** A revisited query (a tab switch, a filter toggled back) answers from here. */
const RESULT_CACHE_TTL_MS = 60_000;
const RESULT_CACHE_MAX = 20;

export type GitHubPrSearchPage = {
  key: string;
  baseKey: string;
  items: GitHubPrListItem[];
  totalCount: number;
  nextCursor: string | null;
  error: SearchGitHubPrsError | null;
};

const resultCache = new Map<string, { at: number; page: GitHubPrSearchPage }>();

function readCache(key: string): GitHubPrSearchPage | null {
  const hit = resultCache.get(key);
  if (!hit || Date.now() - hit.at > RESULT_CACHE_TTL_MS) return null;
  return hit.page;
}

/** Moves when the account changes: a search that started before keeps nothing. */
let accountGeneration = 0;

function writeCache(page: GitHubPrSearchPage, generation: number): void {
  if (page.error || generation !== accountGeneration) return;
  setBounded(resultCache, page.key, { at: Date.now(), page }, RESULT_CACHE_MAX);
}

const staleListeners = new Set<() => void>();

/**
 * Drops every kept search answer and re-runs the visible one. Called after
 * ADE changes a PR's labels or assignees, which can move it in or out of a
 * filtered list (the main process drops its own copy on the same write).
 */
export function forgetGitHubPrSearchResults(): void {
  resultCache.clear();
  for (const listener of staleListeners) listener();
}

// The answers were read under the signed-in account. Their keys name the
// copy only part way, so a sign-out or a change of account drops them all
// (this computer's projects search again, nothing is lost).
registerAccountOwnedCache("prs: GitHub PR search results", () => {
  accountGeneration += 1;
  forgetGitHubPrSearchResults();
});

const SEARCH_UNSUPPORTED_ANSWER = new RegExp(`is not callable|not exposed through ${PRODUCT_NAME_PATTERN} actions|cannot search GitHub yet|no handler registered`, "i");

/** An older host answers a new action with "not callable" / "not exposed". */
function isMissingActionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return SEARCH_UNSUPPORTED_ANSWER.test(message);
}

/**
 * The GitHub tab's list while a filter is on: GitHub search for this state +
 * filters + text, debounced, with stale answers dropped and pages appended by
 * "Load more". Nothing runs while `enabled` is false, so clearing the filters
 * returns to the snapshot list without a request.
 *
 * Reads go to `pin`, the machine the snapshot list comes from (the
 * repository reader). With no pin nothing is asked.
 */
export function useGitHubPrFilterSearch({
  enabled,
  scopeKey,
  state,
  filters,
  text,
  pin,
}: {
  enabled: boolean;
  /** The project; results never cross projects. */
  scopeKey: string | null;
  /** The machine that searches GitHub for the repository. */
  pin: OpenProjectBinding | null;
  state: GitHubPrSearchState;
  filters: GitHubPrListFilters;
  text: string;
}): {
  /** The answer for exactly this state + filters + text. */
  exact: GitHubPrSearchPage | null;
  /** The newest answer for this state + filters (the text may have moved on). */
  sameFilters: GitHubPrSearchPage | null;
  loading: boolean;
  loadingMore: boolean;
  /** The host cannot search GitHub (older ADE): filter loaded rows instead. */
  unavailable: boolean;
  loadMore: () => void;
  refresh: () => void;
} {
  const supported = typeof window.ade?.prs?.searchGitHubPrs === "function";
  const trimmedText = text.trim();
  const pinKey = pin?.key ?? null;
  const pinRef = React.useRef(pin);
  pinRef.current = pin;
  const baseKey = `${scopeKey ?? ""}|${pinKey ?? ""}|${state}|${githubPrListFiltersKey(filters)}`;
  const key = `${baseKey}|${trimmedText}`;
  const [page, setPage] = React.useState<GitHubPrSearchPage | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [unavailable, setUnavailable] = React.useState(!supported);
  const [refreshNonce, setRefreshNonce] = React.useState(0);
  const seqRef = React.useRef(0);
  const argsRef = React.useRef({ state, filters, text: trimmedText });
  argsRef.current = { state, filters, text: trimmedText };
  const pageRef = React.useRef(page);
  pageRef.current = page;
  const forceNextRef = React.useRef(false);

  React.useEffect(() => {
    if (!enabled || unavailable || !pinRef.current) {
      seqRef.current += 1;
      setLoading(false);
      return undefined;
    }
    const force = forceNextRef.current;
    forceNextRef.current = false;
    const cached = force ? null : readCache(key);
    if (cached) {
      seqRef.current += 1;
      setPage(cached);
      setLoading(false);
      return undefined;
    }
    const seq = ++seqRef.current;
    setLoading(true);
    const timer = window.setTimeout(() => {
      const search = window.ade.prs.searchGitHubPrs;
      const searchPin = pinRef.current;
      if (!search) {
        setUnavailable(true);
        return;
      }
      if (!searchPin) return;
      const current = argsRef.current;
      const generation = accountGeneration;
      search({ state: current.state, filters: current.filters, text: current.text || null, ...(force ? { force: true } : {}) }, searchPin)
        .then((result: SearchGitHubPrsResult) => {
          if (seq !== seqRef.current) return;
          const next: GitHubPrSearchPage = {
            key,
            baseKey,
            items: result.items ?? [],
            totalCount: result.totalCount ?? 0,
            nextCursor: result.nextCursor ?? null,
            error: result.error ?? null,
          };
          writeCache(next, generation);
          setPage(next);
        })
        .catch((error: unknown) => {
          if (seq !== seqRef.current) return;
          if (isMissingActionError(error)) {
            setUnavailable(true);
            return;
          }
          setPage({
            key,
            baseKey,
            items: [],
            totalCount: 0,
            nextCursor: null,
            error: { kind: "failed", message: plainErrorText(error, `${BRAND.NAME} couldn't search GitHub.`) },
          });
        })
        .finally(() => {
          if (seq === seqRef.current) setLoading(false);
        });
    }, GITHUB_PR_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [baseKey, enabled, key, refreshNonce, unavailable]);

  React.useEffect(() => {
    const listener = () => setRefreshNonce((value) => value + 1);
    staleListeners.add(listener);
    return () => {
      staleListeners.delete(listener);
    };
  }, []);

  const loadMore = React.useCallback(() => {
    const current = pageRef.current;
    const search = window.ade.prs.searchGitHubPrs;
    const searchPin = pinRef.current;
    if (!current || current.key !== key || !current.nextCursor || loadingMore || !search || !searchPin) return;
    const seq = seqRef.current;
    setLoadingMore(true);
    const args = argsRef.current;
    const generation = accountGeneration;
    search({ state: args.state, filters: args.filters, text: args.text || null, cursor: current.nextCursor }, searchPin)
      .then((result) => {
        if (seq !== seqRef.current || pageRef.current?.key !== current.key) return;
        if (result.error) {
          setPage({ ...current, error: result.error });
          return;
        }
        const seen = new Set(current.items.map((item) => item.id));
        const next: GitHubPrSearchPage = {
          ...current,
          items: [...current.items, ...(result.items ?? []).filter((item) => !seen.has(item.id))],
          nextCursor: result.nextCursor ?? null,
          totalCount: result.totalCount ?? current.totalCount,
        };
        writeCache(next, generation);
        setPage(next);
      })
      .catch(() => undefined)
      .finally(() => setLoadingMore(false));
  }, [key, loadingMore]);

  const refresh = React.useCallback(() => {
    forceNextRef.current = true;
    resultCache.delete(key);
    setRefreshNonce((value) => value + 1);
  }, [key]);

  const active = enabled && !unavailable;
  return {
    exact: active && page?.key === key ? page : null,
    sameFilters: active && page?.baseKey === baseKey ? page : null,
    loading: active && loading,
    loadingMore,
    unavailable: enabled && unavailable,
    loadMore,
    refresh,
  };
}
