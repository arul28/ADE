import React from "react";
import { Desktop, Plus } from "@phosphor-icons/react";
import { useLocation, useNavigate } from "react-router-dom";
import { EmptyState } from "../ui/EmptyState";
import { Button } from "../ui/Button";
import { PrsProvider, usePrs } from "./state/PrsContext";
import { CreatePrModal, type CreatePrModalInitialValues } from "./CreatePrModal";
import { selectActiveProjectRoot, useAppStore } from "../../state/appStore";
import { useDialogBus } from "../../lib/useDialogBus";
import { GitHubTab } from "./tabs/GitHubTab";
import type { GitHubTabSort } from "./tabs/prBlockedSort";
import { PrsListHostProvider } from "./shared/PrsListHost";
import { ProjectSidebarSlot, useHasProjectSidebar } from "../app/projectSidebar/ProjectSidebarSlot";
import { SANS_FONT, fgTint } from "../lanes/laneDesignTokens";
import {
  buildPrsRouteSearch,
  parsePrsRouteState,
  prRouteCoordinatesMatch,
  prRouteSelectionTarget,
  prRouteTargetsEqual,
  readStoredPrsRoute,
  writeStoredPrsRoute,
  type PrDetailRouteTab,
  type PrRouteSelectionTarget,
} from "./prsRouteState";
import type { PrSummary } from "../../../shared/types";
import { settingsRouteFor } from "../settings/settingsManifest";
import { DirectPrsList } from "./DirectPrsList";
import { BRAND } from "../../../shared/brand";
import { useLinearWorkspaceTeamKeys } from "../issues/linearIssueStore";

type PrRefreshArgs = { prId?: string; prIds?: string[] };

function parseParams(search: string): URLSearchParams {
  return new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
}

function parseHashParams(hash: string): URLSearchParams {
  const queryIndex = hash.indexOf("?");
  if (queryIndex < 0) return new URLSearchParams();
  return parseParams(hash.slice(queryIndex + 1));
}

function createInitialValuesFromParams(params: URLSearchParams): CreatePrModalInitialValues | null {
  const create = params.get("create");
  if (create !== "1" && create !== "true") return null;

  const sourceLaneId = (params.get("sourceLaneId") ?? params.get("laneId") ?? "").trim();
  const target = params.get("target") === "primary" ? "primary" : null;
  return {
    sourceLaneId: sourceLaneId || null,
    target,
  };
}

function readCreatePrRouteRequest(args: { search: string; hash: string }): {
  key: string;
  initialValues: CreatePrModalInitialValues;
} | null {
  const searchParams = parseParams(args.search);
  const searchInitialValues = createInitialValuesFromParams(searchParams);
  if (searchInitialValues) {
    return {
      key: searchParams.toString(),
      initialValues: searchInitialValues,
    };
  }

  const hashParams = parseHashParams(args.hash);
  if (!args.hash.startsWith("#/prs")) return null;
  const initialValues = createInitialValuesFromParams(hashParams);
  if (!initialValues) return null;
  return {
    key: hashParams.toString(),
    initialValues,
  };
}

function createInitialValuesFromDialogProps(props?: Record<string, unknown>): CreatePrModalInitialValues | null {
  if (!props) return null;
  const sourceLaneId = typeof props.sourceLaneId === "string" ? props.sourceLaneId.trim() : "";
  const target = props.target === "primary" ? "primary" : null;
  if (!sourceLaneId && !target) return null;
  return { sourceLaneId: sourceLaneId || null, target };
}

/** The `/prs` search that names a selection, keeping per-PR deep-link params while they still point at it. */
function canonicalPrsRouteSearch(args: {
  search: string;
  hash: string;
  prs: ReadonlyArray<Pick<PrSummary, "id" | "githubPrNumber" | "repoOwner" | "repoName">>;
  selectedPrId: string | null;
  selectedPrTarget: PrRouteSelectionTarget | null;
  detailTab: PrDetailRouteTab | null;
  githubSort: GitHubTabSort | null;
}): string {
  const { selectedPrId, selectedPrTarget, prs } = args;
  const current = parsePrsRouteState({ search: args.search, hash: args.hash });
  const localSelectedPr = selectedPrId ? prs.find((pr) => pr.id === selectedPrId) ?? null : null;
  const target = selectedPrTarget ?? (localSelectedPr ? {
    prId: localSelectedPr.id,
    prNumber: localSelectedPr.githubPrNumber,
    repoOwner: localSelectedPr.repoOwner,
    repoName: localSelectedPr.repoName,
  } : null);
  // A route can carry only a local id while the matching ADE row already
  // provides coordinates. Enrich that partial target once, then serialize
  // the single resolved target consistently.
  const routeTarget = target && localSelectedPr ? {
    ...target,
    prNumber: target.prNumber ?? localSelectedPr.githubPrNumber,
    repoOwner: target.repoOwner ?? localSelectedPr.repoOwner,
    repoName: target.repoName ?? localSelectedPr.repoName,
  } : target;
  const hasPrNumber = routeTarget?.prNumber != null;
  const hasCoordinates = Boolean(routeTarget?.repoOwner && routeTarget.repoName && hasPrNumber);
  // Coordinate targets deliberately omit a missing local id. This keeps the
  // route addressable on the GitHub surface instead of sending a foreign or
  // not-yet-hydrated ADE id back through PrsContext.
  const routePrId = selectedPrId ?? (hasCoordinates ? null : routeTarget?.prId ?? null);
  // Preserve per-PR deep-link params (eventId/threadId/commitSha) as long as
  // the URL still points at the same selected PR, including coordinate-only
  // routes. When the PR changes, stale deep-link params get dropped.
  const sameCoordinateTarget = Boolean(
    routeTarget?.prNumber != null
    && current.prNumber != null
    && prRouteCoordinatesMatch(routeTarget, current),
  );
  const preserveDeepLinks = current.prId === routePrId || sameCoordinateTarget;
  const deepLinks = preserveDeepLinks
    ? { eventId: current.eventId, threadId: current.threadId, commitSha: current.commitSha }
    : { eventId: null, threadId: null, commitSha: null };
  return buildPrsRouteSearch({
    activeTab: "normal",
    selectedPrId: routePrId,
    selectedPrNumber: hasPrNumber ? routeTarget?.prNumber ?? null : null,
    repoOwner: hasCoordinates ? routeTarget?.repoOwner ?? null : null,
    repoName: hasCoordinates ? routeTarget?.repoName ?? null : null,
    detailTab: args.detailTab,
    githubSort: args.githubSort,
    ...deepLinks,
  });
}

/**
 * Keeps the Linear team keys fresh (at most hourly) for the PR markdown, which
 * turns a typed `ADE-123` into a link to the issue in ADE. Mounted only while
 * the page is shown: a parked page must not read or listen.
 */
function LinearTeamKeysWhileShown() {
  useLinearWorkspaceTeamKeys();
  return null;
}

const NO_DIALOG_BUS_HANDLERS = {};

function PRsPageInner({ active }: { active: boolean }) {
  const navigate = useNavigate();
  const location = useLocation();
  const projectRoot = useAppStore(selectActiveProjectRoot);
  const refreshLanes = useAppStore((state) => state.refreshLanes);
  const {
    prs,
    lanes,
    mergeMethod,
    selectedPrId,
    setSelectedPrId,
    loading,
    error,
    refresh,
    reader,
  } = usePrs();
  // No machine: `direct` shows the account's read-only list, `none` an empty state.
  const direct = reader.kind === "direct";
  const noMachine = reader.kind !== "machine";

  const [createPrOpen, setCreatePrOpen] = React.useState(false);
  const [createPrInitialValues, setCreatePrInitialValues] = React.useState<CreatePrModalInitialValues | null>(null);
  const consumedCreateRouteKeyRef = React.useRef<string | null>(null);
  const hasProjectSidebar = useHasProjectSidebar();
  const [listHost, setListHost] = React.useState<HTMLElement | null>(null);
  const lastRouteLocationKeyRef = React.useRef<string | null>(null);
  const lastAppliedSelectionKeyRef = React.useRef<string | null>(null);
  const [selectedPrTarget, setSelectedPrTarget] = React.useState<PrRouteSelectionTarget | null>(() => {
    try {
      // The page's own location, not the window's: a page mounted for a
      // project the window has not navigated to yet reads its own route.
      return prRouteSelectionTarget(parsePrsRouteState({
        search: location.search,
        hash: window.location.hash,
      }));
    } catch {
      return null;
    }
  });
  const [selectedDetailTab, setSelectedDetailTab] = React.useState<PrDetailRouteTab | null>(() => {
    try {
      return parsePrsRouteState({ search: location.search, hash: window.location.hash }).detailTab;
    } catch {
      return null;
    }
  });
  const [githubSort, setGithubSort] = React.useState<GitHubTabSort | null>(() => {
    try {
      return parsePrsRouteState({ search: location.search, hash: window.location.hash }).githubSort;
    } catch {
      return null;
    }
  });
  const visibleLanes = lanes;
  // What the page shows now, for the route reader's plain-`/prs` case (it
  // must not depend on the selection, or it would re-run on its own writes).
  const latestSelectionRef = React.useRef({ prs, selectedPrId, selectedPrTarget, detailTab: selectedDetailTab, githubSort });
  latestSelectionRef.current = { prs, selectedPrId, selectedPrTarget, detailTab: selectedDetailTab, githubSort };
  // The last search this page wrote itself, so the reader can tell its own
  // write from a navigation someone else made.
  const lastWrittenSearchRef = React.useRef<string | null>(null);

  const handleRefresh = React.useCallback(async (args: PrRefreshArgs = {}) => {
    const targeted = Boolean(args.prId || (args.prIds?.length ?? 0) > 0);
    await Promise.all([
      refresh(args),
      targeted ? Promise.resolve() : refreshLanes({ includeStatus: false, includeSnapshots: false }).catch(() => {}),
    ]);
  }, [refresh, refreshLanes]);

  const handleSelectPr = React.useCallback((id: string | null, target: PrRouteSelectionTarget | null) => {
    setSelectedPrId(id);
    setSelectedPrTarget(target ? { ...target, prId: id ?? target.prId } : null);
  }, [setSelectedPrId]);

  // Only "blocked" is a durable URL preference; the default (updated) clears it.
  const handleGithubSortChange = React.useCallback((next: GitHubTabSort) => {
    setGithubSort(next === "blocked" ? "blocked" : null);
  }, []);

  const openCreatePr = React.useCallback((props?: Record<string, unknown>) => {
    setCreatePrInitialValues(createInitialValuesFromDialogProps(props));
    setCreatePrOpen(true);
  }, []);
  const closeCreatePr = React.useCallback(() => setCreatePrOpen(false), []);

  // The bus is global: a PRs page parked behind another project must not open
  // its dialog for a request meant for the page on screen.
  const createPrBusHandlers = React.useMemo(
    () => (active ? { onOpen: openCreatePr, onClose: closeCreatePr } : NO_DIALOG_BUS_HANDLERS),
    [active, closeCreatePr, openCreatePr],
  );
  useDialogBus("prs.create", createPrBusHandlers);

  const handlePrCreated = React.useCallback(async (created: PrSummary[]) => {
    await handleRefresh();
    const first = created[0];
    if (!first) return;
    setSelectedPrId(first.id);
    setSelectedPrTarget({
      prId: first.id,
      prNumber: first.githubPrNumber,
      repoOwner: first.repoOwner,
      repoName: first.repoName,
    });
  }, [handleRefresh, setSelectedPrId, setSelectedPrTarget]);

  React.useEffect(() => {
    if (!active || location.pathname !== "/prs") return;
    const syncFromLocation = () => {
      try {
        const locationKey = `${location.pathname}${location.search}${window.location.hash}`;
        const locationChanged = lastRouteLocationKeyRef.current !== locationKey;
        lastRouteLocationKeyRef.current = locationKey;
        const routeState = parsePrsRouteState({
          search: location.search,
          hash: window.location.hash,
        });
        const createRequest = readCreatePrRouteRequest({
          search: location.search,
          hash: window.location.hash,
        });
        const routeTarget = prRouteSelectionTarget(routeState);
        const hasExplicitPrSelection = routeTarget !== null;
        const prNumberMatch = routeState.prNumber == null
          ? null
          : prs.find((pr) => prRouteCoordinatesMatch(
            {
              prNumber: pr.githubPrNumber,
              repoOwner: pr.repoOwner,
              repoName: pr.repoName,
            },
            routeState,
          ))?.id ?? null;
        const localRouteId = routeState.prId && (
          loading || prs.some((pr) => pr.id === routeState.prId)
        )
          ? routeState.prId
          : null;
        // Re-applied only when the URL or what it resolves to changes (the
        // ADE row arriving after load). A plain reload of the PR list must
        // not put the URL's previous PR back over a row the user just picked
        // (the list then highlighted one PR while the detail showed another).
        const selectionKey = `${locationKey}|${localRouteId ?? prNumberMatch ?? ""}`;
        const selectionChanged = lastAppliedSelectionKeyRef.current !== selectionKey;
        lastAppliedSelectionKeyRef.current = selectionKey;
        // A plain `/prs` (the PRs tab, the command palette) names no PR. It
        // keeps the page's selection, or brings back the page's stored route,
        // instead of clearing what the page shows. The page's own write of an
        // empty selection (a filter that emptied the list) is not one.
        const plainRoute = !hasExplicitPrSelection
          && !createRequest
          && !routeState.laneId
          && routeState.detailTab == null
          && routeState.githubSort == null;
        if (plainRoute && locationChanged && location.search !== lastWrittenSearchRef.current) {
          const latest = latestSelectionRef.current;
          if (latest.selectedPrId || latest.selectedPrTarget) {
            const nextSearch = canonicalPrsRouteSearch({ ...latest, search: location.search, hash: window.location.hash });
            if (nextSearch !== location.search) {
              lastWrittenSearchRef.current = nextSearch;
              void navigate({ pathname: location.pathname, search: nextSearch }, { replace: true });
            }
            return;
          }
          const stored = readStoredPrsRoute(projectRoot);
          const storedSearch = stored?.startsWith("/prs?") ? stored.slice("/prs".length) : null;
          if (storedSearch && prRouteSelectionTarget(parsePrsRouteState({ search: storedSearch, hash: "" }))) {
            void navigate({ pathname: location.pathname, search: storedSearch }, { replace: true });
            return;
          }
        }
        if ((hasExplicitPrSelection && selectionChanged) || locationChanged) {
          // A coordinate route is still valid without an ADE row. Keep the
          // route target alive, but only hand a local id to PrsContext once
          // that row is actually present.
          setSelectedPrId(localRouteId ?? prNumberMatch);
          setSelectedPrTarget((previous) => (
            prRouteTargetsEqual(previous, routeTarget) ? previous : routeTarget
          ));
          setSelectedDetailTab(routeState.detailTab);
          setGithubSort(routeState.githubSort);
        }
        if (createRequest && consumedCreateRouteKeyRef.current !== createRequest.key) {
          consumedCreateRouteKeyRef.current = createRequest.key;
          setCreatePrInitialValues(createRequest.initialValues);
          setCreatePrOpen(true);
        } else if (!createRequest) {
          consumedCreateRouteKeyRef.current = null;
        }
      } catch {
        // Ignore malformed URLs and fall back to current state.
      }
    };

    syncFromLocation();
    window.addEventListener("popstate", syncFromLocation);
    window.addEventListener("hashchange", syncFromLocation);
    return () => {
      window.removeEventListener("popstate", syncFromLocation);
      window.removeEventListener("hashchange", syncFromLocation);
    };
  }, [active, location.hash, location.pathname, location.search, loading, navigate, projectRoot, prs, setSelectedPrId]);

  // The URL follows the selection. This effect owns one direction only: it
  // runs when the selection changes, never in the pass where the URL changed.
  // That pass belongs to the reader above, and its state updates have not
  // rendered yet, so writing here would put the previous PR's URL back over
  // the new one. The two then swapped on every render (about 50 navigations a
  // second, each reloading the PR detail) until Chromium's navigation flood
  // guard dropped them, which is how one deep link to a PR without a local
  // row drained the GitHub quota on 2026-11-28.
  const writerLocationKeyRef = React.useRef<string | null>(null);
  const writerSelectionRef = React.useRef<unknown[] | null>(null);
  React.useEffect(() => {
    const locationKey = `${location.pathname}${location.search}${location.hash}`;
    const locationMoved = writerLocationKeyRef.current !== locationKey;
    writerLocationKeyRef.current = locationKey;
    const selection = [selectedPrId, selectedPrTarget, selectedDetailTab, githubSort];
    const previousSelection = writerSelectionRef.current;
    writerSelectionRef.current = selection;
    // The first selection came from the URL the page mounted with: nothing to write.
    const selectionChanged = previousSelection != null && selection.some((value, index) => value !== previousSelection[index]);
    if (!active || location.pathname !== "/prs") return;
    // A URL change with the selection as it was is the reader's pass. A new
    // selection is written even when the URL moved in the same render: it is
    // newer than that URL. A new PR list alone only enriches a settled URL.
    if (locationMoved && !selectionChanged) return;
    const nextSearch = canonicalPrsRouteSearch({
      search: location.search,
      hash: location.hash,
      prs,
      selectedPrId,
      selectedPrTarget,
      detailTab: selectedDetailTab,
      githubSort,
    });
    if (location.search === nextSearch) return;
    lastWrittenSearchRef.current = nextSearch;
    void navigate({ pathname: location.pathname, search: nextSearch }, { replace: true });
  }, [
    active,
    prs,
    selectedPrId,
    selectedPrTarget,
    selectedDetailTab,
    githubSort,
    location.pathname,
    location.search,
    location.hash,
    navigate,
  ]);

  React.useEffect(() => {
    if (location.pathname !== "/prs") return;
    if (readCreatePrRouteRequest({ search: location.search, hash: window.location.hash })) return;
    const hash = location.hash ?? "";
    const hashRoute = hash.startsWith("#/prs") ? hash.slice(1) : null;
    writeStoredPrsRoute(hashRoute ?? `${location.pathname}${location.search}`, projectRoot);
  }, [location.hash, location.pathname, location.search, projectRoot]);

  // No computer that has this project is online, so nothing can read its pull
  // requests. Nothing is called in this state (PrsProvider reads nothing).
  const noMachineContent = direct ? (
    // A hidden page passes no repository, so the read has no subscriber and does not poll.
    <DirectPrsList repo={active ? reader.repo : null} />
  ) : noMachine ? (
    <EmptyState
      title="No computer is online"
      description={`Pull requests are read through a computer that has this project. Open ${BRAND.NAME} on one, or connect it.`}
      icon={Desktop}
      iconSize={32}
      className="m-auto"
    >
      <Button
        type="button"
        size="sm"
        className="mt-4"
        onClick={() => void navigate(settingsRouteFor("machines.list"))}
      >
        Machines
      </Button>
    </EmptyState>
  ) : null;

  // Once the list has been on screen, a failed or refused read never takes it
  // down: the list keeps the last pull requests it read (GitHub refusing for a
  // spent quota emptied the page over data it already had).
  const listShownRef = React.useRef(false);
  const errorContent = !noMachine && error && prs.length === 0 && !listShownRef.current ? (
    <EmptyState title="PRs" description={`Failed to load PRs: ${error}`}>
      <button
        type="button"
        onClick={() => void handleRefresh()}
        className="mt-4 flex items-center gap-2"
        style={{
          height: 30,
          padding: "0 14px",
          borderRadius: 9,
          fontFamily: SANS_FONT,
          fontSize: 12,
          fontWeight: 600,
          color: "#fff",
          background: "linear-gradient(135deg, #A78BFA 0%, #8B5CF6 100%)",
          border: "none",
          cursor: "pointer",
          boxShadow: `0 2px 8px rgba(139,92,246,0.30), inset 0 1px 0 ${fgTint(10)}`,
          transition: "all 150ms ease",
        }}
      >
        Retry
      </button>
    </EmptyState>
  ) : null;

  const loadingContent = !errorContent && loading && prs.length === 0 && !listShownRef.current ? (
    <div className="flex flex-1 flex-col items-center justify-center gap-3">
      <style>{`
        @keyframes prs-shimmer {
          0% { background-position: -200% 0; }
          100% { background-position: 200% 0; }
        }
        .prs-shimmer-bar {
          background: linear-gradient(90deg, rgba(167,139,250,0.04) 25%, rgba(167,139,250,0.10) 50%, rgba(167,139,250,0.04) 75%);
          background-size: 200% 100%;
          /* steps = 1.8s x 30; see ade-launch-rail-sheen in index.css. */
          animation: prs-shimmer 1.8s steps(54) infinite;
        }
      `}</style>
      <div className="prs-shimmer-bar h-4 w-44 rounded-md" />
      <div style={{ fontFamily: SANS_FONT, fontSize: 12, color: "var(--color-muted-fg)" }}>
        Loading pull requests...
      </div>
    </div>
  ) : null;

  const createPrButton = (
    <button
      type="button"
      data-tour="prs.createBtn"
      aria-label="Create PR"
      title="Create PR"
      onClick={() => openCreatePr()}
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-tone-[#C4B5FD] transition-colors duration-150 hover:bg-[rgba(167,139,250,0.14)] hover:text-tone-[#EDE9FE]"
      style={{ background: "rgba(167,139,250,0.08)", border: "1px solid rgba(167,139,250,0.16)" }}
    >
      <Plus size={13} weight="bold" />
    </button>
  );
  const listReady = !noMachineContent && !errorContent && !loadingContent;
  if (listReady) listShownRef.current = true;

  // The list column: an empty host that the GitHub view fills with its own
  // controls and list. Create PR sits at the end of its search row; while the
  // list is loading or failed, it has a row of its own.
  const listColumn = (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="prs-list-column" data-tour="prs.list">
      {listReady || noMachine ? null : (
        <div className="flex shrink-0 items-center justify-end px-2.5 pb-2 pt-1">{createPrButton}</div>
      )}
      <div ref={setListHost} className="flex min-h-0 flex-1 flex-col" />
    </div>
  );

  return (
    <div className="flex h-full min-w-0" style={{ background: "var(--chat-canvas-bg)" }}>
      {active ? <LinearTeamKeysWhileShown /> : null}
      {hasProjectSidebar ? (
        <ProjectSidebarSlot active={active}>{listColumn}</ProjectSidebarSlot>
      ) : (
        <div className="flex h-full w-[320px] shrink-0 flex-col" style={{ borderRight: `1px solid ${fgTint(6)}` }}>
          {listColumn}
        </div>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <PrsListHostProvider host={listHost}>
          {noMachineContent ?? errorContent ?? loadingContent ?? (
            <GitHubTab
              lanes={visibleLanes}
              mergeMethod={mergeMethod}
              selectedPrId={selectedPrId}
              selectedPrTarget={selectedPrTarget}
              onSelectPr={handleSelectPr}
              selectedDetailTab={selectedDetailTab}
              onDetailTabChange={setSelectedDetailTab}
              selectedSort={githubSort}
              onSortChange={handleGithubSortChange}
              onRefreshAll={handleRefresh}
              active={active}
              searchRowAction={createPrButton}
            />
          )}
        </PrsListHostProvider>
      </div>

      {/* A dialog draws in a portal over the whole window, so a parked page
          hides its open dialog until it is shown again. */}
      <CreatePrModal
        open={createPrOpen && !noMachine && active}
        onOpenChange={setCreatePrOpen}
        onCreated={handlePrCreated}
        initialValues={createPrInitialValues}
      />
    </div>
  );
}

export function PRsPage({ active = true }: { active?: boolean } = {}) {
  const providerKey = useAppStore((state) =>
    state.projectBinding?.key ?? state.project?.rootPath ?? "__no_project__"
  );

  return (
    <PrsProvider key={providerKey} active={active}>
      <PRsPageInner active={active} />
    </PrsProvider>
  );
}
