import {
  memo,
  useCallback,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
  type ReactNode,
} from "react";
import { CaretRight, FolderSimple, MagnifyingGlass } from "@phosphor-icons/react";
import type { RecentProjectGroup } from "../app/projectTabGrouping";
import { ACCOUNT_MACHINE_TARGET_PREFIX, recentProjectLocationKey } from "../app/projectTabGrouping";
import type { AppState } from "../../state/appStore";
import type { useWebMachines } from "../../webclient/workspace/WebWorkspaceContext";
import { matchesAllWords, searchWords } from "../../lib/searchWords";
import { FitList } from "../home/HomeFitList";
import { Dialog } from "../ui/dialog";
import { LaneShareHomeRows } from "../laneShare/guest/LaneShareHomeRows";
import { WelcomeCardHead } from "./ProjectWelcomeSidePanels";
import { RecentProjectRow, type WebRowChrome } from "./ProjectWelcomeWebRows";
import { welcomeDisplayPath } from "./projectPathText";
import type { HomeLocalGroup, HomeProjectRow } from "./homeProjectRows";
import { requestCopiesMenu } from "./removeProjectRequest";
import type { RecentProjectSummary, RemoteRuntimeConnectionState } from "../../../shared/types";
import type { LaneShareReceivedEntry } from "../../../shared/types/laneShare";

type WebMachine = ReturnType<typeof useWebMachines>[number];

type RowContext = {
  connectionByTarget: Map<string, RemoteRuntimeConnectionState>;
  connectingKeys: Set<string>;
  pendingForgetKeys: Set<string>;
  /** The row whose open is in flight; every other row waits. */
  openingRowKey: string | null;
  /** The open local project's root, to mark its row open. */
  openRootPath: string | null;
  projectBinding: AppState["projectBinding"];
  webMode: boolean;
  webMachineByKey: Map<string, WebMachine>;
  /** Web: machines by account machine key (an account row names its computer that way). */
  webMachineByAccountKey: Map<string, WebMachine>;
  onOpen: (rp: RecentProjectSummary) => void;
  onTogglePin: (group: RecentProjectGroup) => Promise<void> | void;
  /** The row's X: the remove window for an account project, forget with Undo for a local folder. */
  onRemove: (row: HomeProjectRow) => void;
  /** A row hidden from this list: list it again. */
  onShowAgain: (row: HomeProjectRow) => void;
  /** "Hide all" on an "Only on <computer>" line; absent on the web (nothing is kept there). */
  onHideGroup?: (group: HomeLocalGroup) => void;
  onMerge: (rp: RecentProjectSummary) => void;
  onRowMenu: (menu: { x: number; y: number; key: string }) => void;
};

function webMachineFor(ctx: RowContext, targetId: string | undefined): WebMachine | null {
  if (!ctx.webMode || !targetId) return null;
  if (targetId.startsWith(ACCOUNT_MACHINE_TARGET_PREFIX)) {
    return ctx.webMachineByAccountKey.get(targetId.slice(ACCOUNT_MACHINE_TARGET_PREFIX.length)) ?? null;
  }
  return ctx.webMachineByKey.get(targetId) ?? null;
}

/**
 * One project, with its live connection, open and busy state. In the full
 * Projects dialog, `closeDialog` shuts it: the copies menu belongs to the top
 * bar, which a modal dialog covers, so a chip there closes the dialog first.
 */
const ProjectsCardRowView = memo(function ProjectsCardRowView({ row, ctx, closeDialog, namedByGroup = false, hiddenOnList = false }: {
  row: HomeProjectRow;
  ctx: RowContext;
  closeDialog?: () => void;
  /** Under an "Only on <computer>" heading. */
  namedByGroup?: boolean;
  /** Hidden from this list and shown on request: its button lists it again. */
  hiddenOnList?: boolean;
}) {
  const { group, rp, key } = row;
  // The page keys an open in flight by the location it opens.
  const openKey = recentProjectLocationKey(rp);
  const isRemote = rp.kind === "remote" && Boolean(rp.remote);
  const targetId = rp.remote?.targetId;
  const baseState = isRemote && targetId ? (ctx.connectionByTarget.get(targetId) ?? "idle") : null;
  const connectionState: RemoteRuntimeConnectionState | null = ctx.connectingKeys.has(openKey) ? "connecting" : baseState;
  const binding = ctx.projectBinding;
  // Open when the copy in front is any of the row's copies.
  const isOpen = group.locations.some((location) => {
    const summary = location.summary;
    if (summary.kind !== "remote" || !summary.remote) return ctx.openRootPath != null && ctx.openRootPath === summary.rootPath;
    return binding?.kind === "remote"
      && binding.targetId === summary.remote.targetId
      && binding.projectId === summary.remote.projectId;
  });
  const canMerge = !isRemote && Boolean(rp.worktreeOf) && rp.exists;
  const machine = webMachineFor(ctx, targetId);
  // The connect/open stages belong to the row that was clicked. Every other
  // row on the same machine sees the same machine-level "connecting", so it
  // has to be suppressed there explicitly — otherwise one click spins the
  // whole list.
  const isOpeningRow = ctx.openingRowKey === openKey;
  const web: WebRowChrome | null = machine
    ? {
        status: isOpeningRow
          ? "connecting"
          : machine.status === "connecting"
            ? "available"
            : machine.status,
        connectStage: isOpeningRow ? machine.connectStage ?? "Dialing relay…" : null,
        stale: machine.stale,
      }
    : null;
  return (
    <RecentProjectRow
      rp={rp}
      connectionState={connectionState}
      isOpen={isOpen}
      isForgetting={ctx.pendingForgetKeys.has(group.id)}
      busy={ctx.openingRowKey != null && !isOpeningRow}
      onOpen={() => ctx.onOpen(rp)}
      onTogglePin={group.recentKeys.length > 0 ? () => void ctx.onTogglePin(group) : undefined}
      onForget={() => (hiddenOnList ? ctx.onShowAgain(row) : ctx.onRemove(row))}
      restores={hiddenOnList}
      removeLabel={hiddenOnList
        ? `Show ${group.displayName} on this list`
        : row.kind === "account" ? `Remove ${group.displayName}…` : `Remove ${rp.displayName} from this list`}
      onMerge={canMerge ? () => ctx.onMerge(rp) : undefined}
      onContextMenu={(event) => {
        event.preventDefault();
        ctx.onRowMenu({ x: event.clientX, y: event.clientY, key });
      }}
      primary={group.primary}
      locations={group.locations}
      repository={row.repository}
      computers={row.computers}
      iconDataUrl={row.iconDataUrl}
      local={row.kind === "local"}
      namedByGroup={namedByGroup}
      onShowCopies={row.kind === "account"
        ? (anchor) => {
            closeDialog?.();
            requestCopiesMenu({ ...anchor, projectId: row.key });
          }
        : undefined}
      lastActiveAt={group.lastOpenedAt}
      web={web}
    />
  );
});

type RowItem = { key: string; row: boolean; node: ReactNode };

/**
 * Rows the card renders inline. A card is never taller than this many rows,
 * and every rendered row costs style and layout on each pass over Home (the
 * add window's open is three such passes), so the rest live only in the
 * "N more" dialog.
 */
const INLINE_ROW_CAP = 40;

/** The first `cap` rows with their headings, and how many rows were left out. */
function capRowItems(items: readonly RowItem[], cap: number): { items: RowItem[]; unrendered: number } {
  const kept: RowItem[] = [];
  let rowsKept = 0;
  let unrendered = 0;
  for (const item of items) {
    if (item.row && rowsKept >= cap) {
      unrendered += 1;
      continue;
    }
    if (rowsKept >= cap) continue;
    kept.push(item);
    if (item.row) rowsKept += 1;
  }
  // A heading with no row after it goes too.
  while (kept.length > 0 && !kept[kept.length - 1]!.row) kept.pop();
  return { items: kept, unrendered };
}

function folderCountLabel(count: number, computerName: string): string {
  return `${count} ${count === 1 ? "folder" : "folders"} only on ${computerName}`;
}

/** Which "Only on <computer>" groups show their folders. */
type GroupFold = { open: ReadonlySet<string>; toggle: (key: string) => void };

/**
 * The list's lines: hidden rows on request, the account's projects, then each
 * computer's folders that are on no account project. A computer's folders
 * start folded into one line ("12 folders only on windows") that opens on a
 * press: they are often a test's or an agent's leftovers.
 */
function buildRowItems({
  rows,
  hiddenRows,
  localGroups,
  revealHidden,
  fold,
  searching = false,
  ctx,
  closeDialog,
}: {
  rows: readonly HomeProjectRow[];
  hiddenRows: readonly HomeProjectRow[];
  localGroups: readonly HomeLocalGroup[];
  revealHidden: boolean;
  fold: GroupFold;
  /** A search shows every group open, with no fold or Hide all. */
  searching?: boolean;
  ctx: RowContext;
  closeDialog?: () => void;
}): RowItem[] {
  const items: RowItem[] = [];
  const head = (key: string, label: string) => items.push({
    key,
    row: false,
    node: (
      <div key={key} className="kit-eyebrow ade-home-pr-divider ade-welcome-local-head" data-fit-head title={label}>
        {label}
      </div>
    ),
  });
  const rowItem = (row: HomeProjectRow, extra?: { namedByGroup?: boolean; hiddenOnList?: boolean }) => items.push({
    key: row.key,
    row: true,
    node: <ProjectsCardRowView key={row.key} row={row} ctx={ctx} closeDialog={closeDialog} {...extra} />,
  });
  // Hidden rows first, so the press on "N hidden" shows its result where the person looks.
  if (revealHidden && hiddenRows.length > 0) {
    head("hidden-head", "Hidden from this list");
    for (const row of hiddenRows) rowItem(row, { hiddenOnList: true });
    if (rows.length > 0) head("listed-head", "Listed");
  }
  for (const row of rows) rowItem(row);
  for (const group of localGroups) {
    if (group.rows.length === 0) continue;
    if (!group.label) {
      // No account list (signed out): this computer's recents are the list.
      for (const row of group.rows) rowItem(row);
      continue;
    }
    const open = searching || fold.open.has(group.key);
    const label = folderCountLabel(group.rows.length, group.computerName);
    const onHideGroup = ctx.webMode || searching ? undefined : ctx.onHideGroup;
    // The fold line is a line of the list: the card counts it as a row.
    items.push({
      key: group.key,
      row: true,
      node: (
        <div key={group.key} className="ade-welcome-fold-line">
          <button
            type="button"
            className="ade-welcome-fold"
            aria-expanded={open}
            disabled={searching}
            title={searching ? undefined : open ? `Hide the ${label}` : `Show the ${label}`}
            onClick={() => fold.toggle(group.key)}
          >
            <CaretRight size={11} weight="bold" className="ade-welcome-fold-caret" aria-hidden />
            <span>{label}</span>
          </button>
          {onHideGroup ? (
            <button
              type="button"
              className="ade-welcome-hidden-toggle ade-welcome-fold-hide"
              title={`Hide these folders from this list on this computer. Opening one lists it again.`}
              aria-label={`Hide all ${label} from this list`}
              onClick={() => onHideGroup(group)}
            >
              Hide all
            </button>
          ) : null}
        </div>
      ),
    });
    if (open) for (const row of group.rows) rowItem(row, { namedByGroup: true });
  }
  return items;
}

function useGroupFold(): GroupFold {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback((key: string) => {
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  return useMemo(() => ({ open, toggle }), [open, toggle]);
}

/** What a search looks in: the name, `owner/name`, and every folder path (as shown and as stored). */
function searchText(row: HomeProjectRow): string {
  const paths = row.group.locations.flatMap((location) => {
    const path = location.summary.rootPath;
    return path ? [path, welcomeDisplayPath(path)] : [];
  });
  return [row.group.displayName, row.repository ?? "", ...paths].join("\n").toLowerCase();
}

/**
 * Every project in one dialog, with a search over name, `owner/name` and
 * folder path: the account's projects, the ones hidden from this list, and
 * each computer's other folders. The search box takes focus on open and on
 * any typing; Escape clears it, and a second Escape closes the dialog.
 */
function ProjectsDialog({
  rows,
  hiddenRows,
  localGroups,
  revealHidden,
  ctx,
  onClose,
}: {
  rows: readonly HomeProjectRow[];
  hiddenRows: readonly HomeProjectRow[];
  localGroups: readonly HomeLocalGroup[];
  revealHidden: boolean;
  ctx: RowContext;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  // The rows follow the typing a frame late, so each key paints at once.
  const deferredQuery = useDeferredValue(query);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const fold = useGroupFold();
  // One lowercase text per row, built when the lists change, not per key.
  const texts = useMemo(() => {
    const map = new Map<HomeProjectRow, string>();
    for (const row of [...rows, ...hiddenRows, ...localGroups.flatMap((group) => group.rows)]) map.set(row, searchText(row));
    return map;
  }, [hiddenRows, localGroups, rows]);
  const words = useMemo(() => searchWords(deferredQuery), [deferredQuery]);
  const filtered = useMemo(() => {
    if (words.length === 0) return null;
    const matches = (row: HomeProjectRow) => matchesAllWords(texts.get(row) ?? "", words);
    return {
      rows: rows.filter(matches),
      hiddenRows: hiddenRows.filter(matches),
      localGroups: localGroups
        .map((group) => ({ ...group, rows: group.rows.filter(matches) }))
        .filter((group) => group.rows.length > 0),
    };
  }, [hiddenRows, localGroups, rows, texts, words]);
  const items = useMemo(() => buildRowItems({
    rows: filtered?.rows ?? rows,
    hiddenRows: filtered?.hiddenRows ?? hiddenRows,
    localGroups: filtered?.localGroups ?? localGroups,
    // A search finds hidden projects too; they keep their "show again" button.
    revealHidden: filtered ? true : revealHidden,
    fold,
    searching: filtered != null,
    ctx,
    closeDialog: onClose,
  }), [ctx, filtered, fold, hiddenRows, localGroups, onClose, revealHidden, rows]);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Projects"
      // From the top, so the box stays put while a search shortens the list.
      placement="top"
      width={560}
      maxHeight="78vh"
      initialFocusRef={inputRef}
      onEscapeKeyDown={(event) => {
        // The first Escape clears the search; the next one closes.
        if (!query) return;
        event.preventDefault();
        setQuery("");
      }}
      headerExtra={(
        <label className="ade-welcome-search">
          <MagnifyingGlass size={13} aria-hidden />
          <input
            ref={inputRef}
            className="kit-input"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by name, repository or folder"
            aria-label="Search projects"
            spellCheck={false}
          />
        </label>
      )}
    >
      <div
        className="ade-fit-dialog"
        onKeyDown={(event) => {
          // Typing anywhere in the list goes to the search box.
          if (event.key.length !== 1 || event.metaKey || event.ctrlKey || event.altKey) return;
          if ((event.target as HTMLElement).closest("input, textarea")) return;
          inputRef.current?.focus();
        }}
      >
        {items.length > 0 ? items.map((item) => item.node) : (
          <div className="ade-welcome-empty">
            <strong>Nothing matches “{query.trim()}”</strong>
            The search looks at project names, repositories and folder paths.
          </div>
        )}
      </div>
    </Dialog>
  );
}

/**
 * The home page's Projects widget: the account's projects that fit, then this
 * computer's other folders ("Only on <computer>", folded), the rest behind
 * "more". A gallery preview (`preview`) shows the same rows without the
 * dialog and without taking the page list's ref.
 */
export function ProjectsCard({
  preview,
  rows,
  hiddenRows,
  localGroups,
  count,
  listRef,
  onListKeyDown,
  sharedRows,
  ...ctx
}: RowContext & {
  preview: boolean;
  /** The account's projects. */
  rows: readonly HomeProjectRow[];
  /** Account projects hidden from this list; they count, and show on request. */
  hiddenRows: readonly HomeProjectRow[];
  /** Folders that are no account project, one group per computer. */
  localGroups: readonly HomeLocalGroup[];
  /** The header count: account projects only (local folders when there is no account list). */
  count: number;
  /** Lanes shared with this account and open invites (`useLaneShareHomeRows`). */
  sharedRows: readonly LaneShareReceivedEntry[];
  listRef: MutableRefObject<HTMLDivElement | null>;
  onListKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
}) {
  const [showHidden, setShowHidden] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const closeDialog = useCallback(() => setDialogOpen(false), []);
  const fold = useGroupFold();
  const revealHidden = showHidden && hiddenRows.length > 0;
  const hasProjects = rows.length > 0 || revealHidden || localGroups.some((group) => group.rows.length > 0);
  // The card shows what fits, at most INLINE_ROW_CAP rows; the dialog shows every row.
  const inlineItems = capRowItems(
    buildRowItems({ rows, hiddenRows, localGroups, revealHidden, fold, ctx }),
    INLINE_ROW_CAP,
  );
  const searchable = !preview && (hasProjects || hiddenRows.length > 0);
  return (
    <section className="kit-card ade-home-card ade-home-projects" aria-label="Projects">
      <WelcomeCardHead icon={FolderSimple} title="Projects" count={count > 0 ? count : null}>
        {/* "From this list" hides a project on this computer only; the
            account still has it, so it still counts. This shows them again. */}
        {hiddenRows.length > 0 && !preview ? (
          <button
            type="button"
            className="ade-welcome-hidden-toggle"
            aria-pressed={revealHidden}
            title={revealHidden ? "Stop showing the hidden projects" : "Show the projects hidden from this list"}
            onClick={() => setShowHidden((value) => !value)}
          >
            {hiddenRows.length} hidden
          </button>
        ) : null}
        {searchable ? (
          <button
            type="button"
            className="ade-welcome-icon-button ade-welcome-search-open"
            aria-label="Search projects"
            title="Search projects"
            onClick={() => setDialogOpen(true)}
          >
            <MagnifyingGlass size={13} weight="bold" />
          </button>
        ) : null}
      </WelcomeCardHead>
      {hasProjects ? (
        <div
          id="ade-welcome-project-list"
          ref={preview ? undefined : listRef}
          className="kit-card-body ade-welcome-list"
          data-flush="true"
          onKeyDown={onListKeyDown}
        >
          <FitList
            more={preview ? null : { onMore: () => setDialogOpen(true) }}
            unrendered={preview ? 0 : inlineItems.unrendered}
          >
            {inlineItems.items.map((item) => item.node)}
          </FitList>
        </div>
      ) : hiddenRows.length > 0 ? (
        // Every project is hidden from this list: they still count, so say where they went.
        <div className="ade-welcome-empty">
          <strong>Every project is hidden from this list</strong>
          They stay on your account and on your computers.
          {preview ? null : (
            <button type="button" className="ade-welcome-hidden-toggle" onClick={() => setShowHidden(true)}>
              Show hidden projects
            </button>
          )}
        </div>
      ) : sharedRows.length > 0 && !preview ? null : (
        <div className="ade-welcome-empty">
          <strong>No projects yet</strong>
          {ctx.webMode
            ? "Projects you add on your computers show up here."
            : "Add a folder or clone a repository to get started. You can also drop a folder anywhere on this page."}
        </div>
      )}
      {preview ? null : <LaneShareHomeRows rows={sharedRows} />}
      {dialogOpen ? (
        <ProjectsDialog
          rows={rows}
          hiddenRows={hiddenRows}
          localGroups={localGroups}
          revealHidden={revealHidden}
          ctx={ctx}
          onClose={closeDialog}
        />
      ) : null}
    </section>
  );
}
