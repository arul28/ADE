/**
 * Universal-search seam for the command palette: the debounced backend query
 * (`useUniversalSearch`), the pure highlight/icon/path helpers, and the entity
 * result rows. CommandPalette.tsx keeps the flat-index interleaving,
 * `activateResult`'s kind→navigate switch, and the render loop.
 */
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Camera,
  CaretDown,
  ChatCircle,
  Circle,
  FileText,
  GitCommit,
  GitPullRequest,
  Terminal,
} from "@phosphor-icons/react";
import { BranchIcon, LaneIcon } from "../ui/vcsIcons";
import { clipCaption, PaletteIconTile } from "./commandPaletteMarks";
import { usePaletteRowSelected, type PaletteSelection } from "./CommandPaletteRows";
import type {
  SearchDocKind,
  SearchMatchRange,
  SearchResultItem,
} from "../../../shared/types/search";
import { parseDeeplink } from "../../../shared/deeplinks";
import { relativeTimeCompact } from "../../lib/format";
import { parseWorkSearchQuery } from "../../../shared/workSearch";
import { cn } from "../ui/cn";
import { isAdeAvailable } from "../../lib/adeAvailability";
import { callEachMachine, pinKeys, useOnlineCopyPins, useTabCopyPin } from "../../state/repositoryScope";
import { useAppStore } from "../../state/appStore";
import { originUrlForBinding } from "../lanes/laneMachines";
import { laneMentionLabel, useLaneMentions, type LaneMention } from "../prs/state/accountLaneMentions";

// Debounce before hitting the universal search backend as the user types.
const SEARCH_DEBOUNCE_MS = 150;
// Rows rendered per entity section before a "Show N more" affordance appears.
export const ENTITY_SECTION_PREVIEW = 5;
// Batch of results requested per query; enough to fill several sections at once.
const SEARCH_QUERY_LIMIT = 60;

// Section order + labels for typed entity results, matching the task spec.
const ENTITY_KIND_ORDER: SearchDocKind[] = [
  "chat",
  "terminal",
  "pr",
  "lane",
  "commit",
  "branch",
  "file",
  "linear",
  "artifact",
];

const ENTITY_KIND_LABEL: Record<SearchDocKind, string> = {
  chat: "Chats",
  terminal: "Terminals",
  pr: "PRs",
  lane: "Lanes",
  commit: "Commits",
  branch: "Branches",
  file: "Files",
  linear: "Issues",
  artifact: "Artifacts",
};

const KIND_COLOR: Record<SearchDocKind, string> = {
  chat: "#c4b5fd",
  terminal: "#c4b5fd",
  pr: "#3fb950",
  lane: "#34d399",
  commit: "#fb923c",
  branch: "#34d399",
  file: "#fbbf24",
  linear: "#5e6ad2",
  artifact: "#f472b6",
};

function KindIcon({ kind }: { kind: SearchDocKind }) {
  const color = KIND_COLOR[kind];
  const icon = (() => {
    switch (kind) {
      case "chat":
        return <ChatCircle size={15} weight="fill" />;
      case "terminal":
        return <Terminal size={15} weight="fill" />;
      case "pr":
        return <GitPullRequest size={15} weight="fill" />;
      case "lane":
        return <LaneIcon size={14} weight="fill" />;
      case "commit":
        return <GitCommit size={15} weight="fill" />;
      case "branch":
        return <BranchIcon size={14} weight="fill" />;
      case "file":
        return <FileText size={15} weight="fill" />;
      case "linear":
        return <Circle size={13} weight="fill" />;
      case "artifact":
        return <Camera size={15} weight="fill" />;
      default: {
        const unreachable: never = kind;
        return unreachable;
      }
    }
  })();
  return <PaletteIconTile color={color}>{icon}</PaletteIconTile>;
}

// Bold every bare word/phrase hit in a title. A full multi-word query is not a
// contiguous substring when the user types the words in a different order.
export function highlightTitle(
  title: string,
  query: string,
): React.ReactNode {
  const terms = parseWorkSearchQuery(query).terms;
  if (terms.length === 0) return title;
  const lowerTitle = title.toLowerCase();
  const ranges: Array<{ start: number; end: number }> = [];
  for (const term of terms) {
    const index = lowerTitle.indexOf(term);
    if (index < 0) continue;
    ranges.push({ start: index, end: index + term.length });
  }
  if (ranges.length === 0) return title;
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  ranges.forEach((range, index) => {
    const start = Math.max(cursor, range.start);
    if (range.end <= cursor) return;
    if (start > cursor) nodes.push(title.slice(cursor, start));
    nodes.push(
      <span
        key={`${range.start}:${index}`}
        className="font-semibold text-[var(--color-fg)]"
      >
        {title.slice(start, range.end)}
      </span>,
    );
    cursor = range.end;
  });
  if (cursor < title.length) nodes.push(title.slice(cursor));
  return nodes;
}

// Accent the backend-provided match offsets inside a snippet (no heavy box).
export function highlightRanges(
  snippet: string,
  ranges: SearchMatchRange[],
): React.ReactNode {
  if (!ranges || ranges.length === 0) return snippet;
  const sorted = ranges
    .filter((range) => range.end > range.start && range.start >= 0)
    .slice()
    .sort((a, b) => a.start - b.start);
  if (sorted.length === 0) return snippet;
  const nodes: React.ReactNode[] = [];
  let cursor = 0;
  sorted.forEach((range, i) => {
    const start = Math.max(cursor, Math.min(range.start, snippet.length));
    const end = Math.max(start, Math.min(range.end, snippet.length));
    if (start > cursor) nodes.push(snippet.slice(cursor, start));
    if (end > start) {
      nodes.push(
        <span key={i} className="text-[var(--color-accent)]">
          {snippet.slice(start, end)}
        </span>,
      );
    }
    cursor = end;
  });
  if (cursor < snippet.length) nodes.push(snippet.slice(cursor));
  return nodes;
}

// Recover the repo-relative file path (+ optional line anchor) from a `file`
// result's deepLink (falling back to its doc id, which is `file:<path>` or
// `file:<path>:<line>`).
export function relativeFilePathForResult(
  item: SearchResultItem,
): { path: string; line: number | null } | null {
  const parsed = parseDeeplink(item.deepLink);
  if (parsed.ok && parsed.target.kind === "file") {
    return { path: parsed.target.path, line: parsed.target.line ?? null };
  }
  let rest = item.id.startsWith("file:") ? item.id.slice(5) : item.id;
  const lineMatch = rest.match(/:(\d+)$/);
  rest = rest.replace(/:\d+$/, "");
  return rest.length > 0
    ? { path: rest, line: lineMatch ? Number(lineMatch[1]) : null }
    : null;
}

export type EntitySection = {
  kind: SearchDocKind;
  label: string;
  rows: SearchResultItem[];
  total: number;
};

export type FlatEntity =
  | { type: "result"; item: SearchResultItem }
  | { type: "showMore"; kind: SearchDocKind; hiddenCount: number };

export const SearchResultRow = React.memo(function SearchResultRow({
  item,
  query,
  index,
  selection,
  onActivate,
}: {
  item: SearchResultItem;
  query: string;
  index: number;
  /** The palette's highlight; the row re-renders only when it gains or loses it. */
  selection: PaletteSelection;
  onActivate: (item: SearchResultItem) => void;
}) {
  const isSelected = usePaletteRowSelected(selection, index);
  const time = relativeTimeCompact(item.updatedAt);
  const rawSnippet = item.snippet?.trim() ? item.snippet : "";
  const clipped = rawSnippet ? clipCaption(rawSnippet) : null;
  const snippet = clipped?.text ?? "";
  const snippetRanges = clipped
    ? item.matchRanges
        .filter((range) => range.start < clipped.end)
        .map((range) => ({
          start: range.start,
          end: Math.min(range.end, clipped.end),
        }))
    : [];
  return (
    <li>
      <button
        type="button"
        data-cmd-item
        className={cn(
          "mx-2 flex w-[calc(100%-1rem)] items-center gap-2.5 rounded-lg border border-transparent px-2.5 py-2 text-left transition-colors",
          isSelected ? "bg-fg/[0.06]" : "hover:bg-fg/[0.04]",
        )}
        onMouseEnter={() => selection.set(index)}
        onClick={() => onActivate(item)}
      >
        <KindIcon kind={item.kind} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm text-[var(--color-fg)]">
            {highlightTitle(item.title, query)}
          </div>
          {snippet ? (
            <div className="mt-0.5 truncate text-xs text-[var(--color-muted-fg)]">
              {highlightRanges(snippet, snippetRanges)}
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {item.laneName ? (
            <span className="max-w-[140px] truncate rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-1.5 py-0.5 text-[10px] text-[var(--color-muted-fg)]">
              {item.laneName}
            </span>
          ) : null}
          {time ? (
            <span className="text-[10px] tabular-nums text-[var(--color-muted-fg)]">
              {time}
            </span>
          ) : null}
        </div>
      </button>
    </li>
  );
});

export const ShowMoreRow = React.memo(function ShowMoreRow({
  kind,
  hiddenCount,
  index,
  selection,
  onToggle,
}: {
  kind: SearchDocKind;
  hiddenCount: number;
  index: number;
  selection: PaletteSelection;
  onToggle: (kind: SearchDocKind) => void;
}) {
  const isSelected = usePaletteRowSelected(selection, index);
  return (
    <li>
      <button
        type="button"
        data-cmd-item
        className={cn(
          "mx-2 flex w-[calc(100%-1rem)] items-center gap-2.5 rounded-lg border border-transparent px-2.5 py-2 text-left text-xs transition-colors",
          isSelected
            ? "bg-fg/[0.06] text-[var(--color-fg)]"
            : "text-[var(--color-muted-fg)] hover:bg-fg/[0.04]",
        )}
        onMouseEnter={() => selection.set(index)}
        onClick={() => onToggle(kind)}
      >
        <PaletteIconTile color="#a78bfa">
          <CaretDown size={14} weight="bold" />
        </PaletteIconTile>
        Show {hiddenCount} more
      </button>
    </li>
  );
});

export type UseUniversalSearchResult = {
  loading: boolean;
  /** Chat/terminal content hits are promoted into the Work-first result group. */
  sessionResults: SearchResultItem[];
  sections: EntitySection[];
  flatEntities: FlatEntity[];
  expandedKinds: Set<SearchDocKind>;
  toggleExpandKind: (kind: SearchDocKind) => void;
};

/**
 * Owns the debounced `window.ade.search.query` call, its generation guard,
 * loading state, kind-grouped sections, and the expand-per-kind state. `query`
 * is the already-trimmed needle; `enabled` gates the fetch (false in project-*
 * modes or with no active project). Returns empty sections when disabled.
 */
/**
 * A result the searching machine left without a lane name, named from the
 * account lane index: its own lane id first, else the lanes of its PR (which
 * may be on another machine, so the label names the machine).
 */
function withIndexedLaneName(
  item: SearchResultItem,
  mentions: readonly LaneMention[],
  byPr: ReadonlyMap<number, readonly LaneMention[]>,
): SearchResultItem {
  if (item.laneName || mentions.length === 0) return item;
  const own = item.laneId ? mentions.find((mention) => mention.laneId === item.laneId) : undefined;
  if (own) return { ...item, laneName: own.laneName };
  if (item.kind !== "pr") return item;
  const parsed = parseDeeplink(item.deepLink);
  const prNumber = parsed.ok && parsed.target.kind === "pr" ? parsed.target.prNumber : null;
  const lane = prNumber != null ? byPr.get(prNumber)?.[0] : undefined;
  return lane ? { ...item, laneName: laneMentionLabel(lane) } : item;
}

export function useUniversalSearch(
  query: string,
  enabled: boolean,
  /** Read the repository's copies while true (the palette is open), so the first query already knows them. */
  copiesActive: boolean = enabled,
): UseUniversalSearchResult {
  const [results, setResults] = useState<SearchResultItem[] | null>(null);
  const [totalByKind, setTotalByKind] = useState<
    Partial<Record<SearchDocKind, number>>
  >({});
  const [loading, setLoading] = useState(false);
  const [expandedKinds, setExpandedKinds] = useState<Set<SearchDocKind>>(
    () => new Set(),
  );
  // Monotonic generation guard so a slow search response can never overwrite the
  // results of a newer query.
  const requestRef = useRef(0);
  // Search asks every online copy of the repository (C-fan), the tab's first.
  // A hit from another machine opens through the cross-machine Work and Lanes
  // lists. No copy online: no call and no results.
  const searchPins = useOnlineCopyPins(copiesActive || enabled);
  const searchPinsRef = useRef(searchPins);
  searchPinsRef.current = searchPins;
  const searchPinsKey = pinKeys(searchPins);
  const tabPinKey = useTabCopyPin()?.key ?? null;
  const tabPinKeyRef = useRef(tabPinKey);
  tabPinKeyRef.current = tabPinKey;
  // One read of the account lane index each time the palette opens: a result
  // with no lane name gets it from there (a PR's lane, on any machine).
  const projectBinding = useAppStore((s) => s.projectBinding);
  const laneMentions = useLaneMentions(originUrlForBinding(projectBinding), copiesActive);

  // Collapse every section whenever the query changes (including on close, when
  // the caller resets the query to ""), matching a fresh search.
  useEffect(() => {
    setExpandedKinds(new Set());
  }, [query]);

  // Debounced universal entity search. Generation-guarded so stale responses
  // never clobber newer ones, and previously-rendered results stay visible
  // while a fresh query is in flight (we only clear on an empty/disabled query).
  useEffect(() => {
    if (!enabled) {
      requestRef.current += 1;
      setResults(null);
      setTotalByKind({});
      setLoading(false);
      return;
    }
    const queryApi = window.ade.search?.query;
    // The web client has no project search: nothing to ask, so no results.
    if (!isAdeAvailable(queryApi)) return;
    const pins = searchPinsRef.current;
    if (pins.length === 0) {
      requestRef.current += 1;
      setResults(null);
      setTotalByKind({});
      setLoading(false);
      return;
    }
    const parsedQuery = parseWorkSearchQuery(query);
    const backendQueries = parsedQuery.backendQueries.length > 0
      ? parsedQuery.backendQueries
      : [parsedQuery.backendQuery];
    const requestId = ++requestRef.current;
    setLoading(true);
    const timeout = globalThis.setTimeout(() => {
      void Promise.resolve()
        .then(() => callEachMachine(
          pins,
          (pin) => Promise.all(
            backendQueries.map((backendQuery) => queryApi({
              query: backendQuery,
              limit: SEARCH_QUERY_LIMIT,
            }, pin)),
          ),
          { tabPinKey: tabPinKeyRef.current },
        ))
        .then((machineResults) => {
          if (requestRef.current !== requestId) return;
          // Every machine failed: keep the last results, as one failed call did.
          if (machineResults.every((entry) => !entry.ok)) {
            setLoading(false);
            return;
          }
          const seen = new Set<string>();
          const mergedResults: SearchResultItem[] = [];
          const mergedTotals: Partial<Record<SearchDocKind, number>> = {};
          for (const entry of machineResults) {
            if (!entry.ok) continue;
            const machineTotals: Partial<Record<SearchDocKind, number>> = {};
            for (const result of entry.value) {
              // A client without project search (the web client) answers null.
              if (!result) continue;
              // A synced chat or a shared PR answers from each machine: keep the first.
              for (const item of result.results) {
                const key = `${item.kind}:${item.id}`;
                if (seen.has(key)) continue;
                seen.add(key);
                mergedResults.push(item);
              }
              for (const [kind, total] of Object.entries(result.totalByKind)) {
                if (typeof total !== "number") continue;
                const searchKind = kind as SearchDocKind;
                machineTotals[searchKind] = (machineTotals[searchKind] ?? 0) + total;
              }
            }
            // Machines share most rows, so a kind's total is the largest one
            // machine reports; "show more" never promises rows it cannot show.
            for (const [kind, total] of Object.entries(machineTotals)) {
              const searchKind = kind as SearchDocKind;
              mergedTotals[searchKind] = Math.max(mergedTotals[searchKind] ?? 0, total ?? 0);
            }
          }
          setResults(mergedResults);
          setTotalByKind(mergedTotals);
          setLoading(false);
        })
        .catch(() => {
          if (requestRef.current !== requestId) return;
          // Keep the last results rather than blanking the surface on error.
          setLoading(false);
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      globalThis.clearTimeout(timeout);
    };
  }, [enabled, query, searchPinsKey]);

  // Group results by kind (preserving backend order within each kind) into the
  // fixed section order, carrying the pre-limit total for the "show more" copy.
  const sections = useMemo<EntitySection[]>(() => {
    if (!results || results.length === 0) return [];
    const byKind = new Map<SearchDocKind, SearchResultItem[]>();
    for (const found of results) {
      const item = withIndexedLaneName(found, laneMentions.mentions, laneMentions.byPr);
      // Work owns chat/terminal result presentation. Keeping these rows in the
      // generic entity sections made content hits appear below commands and
      // created a second copy of a cached Work row.
      if (item.kind === "chat" || item.kind === "terminal") continue;
      const bucket = byKind.get(item.kind);
      if (bucket) bucket.push(item);
      else byKind.set(item.kind, [item]);
    }
    const next: EntitySection[] = [];
    for (const kind of ENTITY_KIND_ORDER) {
      const rows = byKind.get(kind);
      if (!rows || rows.length === 0) continue;
      const reportedTotal = totalByKind[kind] ?? rows.length;
      next.push({
        kind,
        label: ENTITY_KIND_LABEL[kind],
        rows,
        total: Math.max(rows.length, reportedTotal),
      });
    }
    return next;
  }, [laneMentions.byPr, laneMentions.mentions, results, totalByKind]);

  // Flattened, keyboard-navigable sequence of entity rows + show-more rows,
  // continuing after the command items in the shared flat index.
  const flatEntities = useMemo<FlatEntity[]>(() => {
    const out: FlatEntity[] = [];
    for (const section of sections) {
      const expanded = expandedKinds.has(section.kind);
      const visible = expanded
        ? section.rows
        : section.rows.slice(0, ENTITY_SECTION_PREVIEW);
      for (const item of visible) out.push({ type: "result", item });
      if (!expanded && section.rows.length > ENTITY_SECTION_PREVIEW) {
        out.push({
          type: "showMore",
          kind: section.kind,
          // Expanding only reveals already-fetched rows, so never promise more
          // than the fetched page actually holds for this kind.
          hiddenCount: Math.min(
            section.total - ENTITY_SECTION_PREVIEW,
            section.rows.length - ENTITY_SECTION_PREVIEW,
          ),
        });
      }
    }
    return out;
  }, [sections, expandedKinds]);

  const toggleExpandKind = useCallback((kind: SearchDocKind) => {
    setExpandedKinds((prev) => {
      const next = new Set(prev);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });
  }, []);

  const sessionResults = useMemo(
    () => (results ?? []).filter((item) => item.kind === "chat" || item.kind === "terminal"),
    [results],
  );

  return {
    loading,
    sessionResults,
    sections,
    flatEntities,
    expandedKinds,
    toggleExpandKind,
  };
}
