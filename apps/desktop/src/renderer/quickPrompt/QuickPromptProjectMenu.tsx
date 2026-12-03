import { useEffect, useMemo, useState } from "react";
import { CaretDown, Check, CircleNotch, Folder } from "@phosphor-icons/react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { adeCloudBinding, isAdeCloudBinding } from "../../shared/adeCloud/binding";
import { projectRecordScope } from "../../shared/projectRecord";
import { QUICK_PROMPT_COPY, type QuickPromptProjectPick } from "../../shared/quickPrompt";
import type { OpenProjectBinding, RecentProjectSummary, RemoteRuntimeConnectionSnapshot } from "../../shared/types";
import { BRAND } from "../../shared/brand";
import { basenameCrossPlatform } from "../../shared/pathDisplay";
import { ACCOUNT_MACHINE_TARGET_PREFIX } from "../components/app/projectTabGrouping";
import { showToast } from "../components/app/toast/toastStore";
import { homeRowRecordScope, withHomeDisplayNames, type HomeProjectRow } from "../components/projects/homeProjectRows";
import { useHomeAccountProjects } from "../components/projects/useHomeAccountProjects";
import { cn } from "../components/ui/cn";
import { MENU_ITEM_CLASS, MENU_LABEL_CLASS, MENU_SCROLL_CLASS, POPOVER_SURFACE_CLASS } from "../components/ui/paneMenuTokens";
import { SmartTooltip } from "../components/ui/SmartTooltip";
import { Z_LAYERS } from "../components/ui/zLayers";
import { plainErrorText } from "../lib/plainError";
import { getProjectIconFromCache, setProjectIconCache } from "../lib/projectIconCache";
import { useProjectRecords } from "../lib/useProjectRecords";
import { useAppStore } from "../state/appStore";

const NO_KEYS: ReadonlySet<string> = new Set();
const NO_ROWS: readonly RecentProjectSummary[] = [];
const NO_COMPUTERS = new Map<string, never>();

/** The project in the pop-up, named as its project tab is. */
function useCurrentProject(): { binding: OpenProjectBinding | null; rootPath: string | null; name: string | null } {
  const binding = useAppStore((s) => s.projectBinding);
  const project = useAppStore((s) => s.project);
  const rootPath = project?.rootPath ?? binding?.rootPath ?? null;
  const scope = projectRecordScope(binding?.gitOriginUrl ?? null);
  const localRoot = binding?.kind === "remote" ? null : rootPath;
  const names = useProjectRecords(scope ? [scope] : [], null, localRoot ? [localRoot] : []);
  const fallback = binding?.displayName ?? project?.displayName ?? null;
  const name = (scope ? names.byScope.get(scope) : undefined)
    ?? (scope && names.cleared.has(scope) && rootPath ? basenameCrossPlatform(rootPath) || undefined : undefined)
    ?? (localRoot ? names.byRoot.get(localRoot) : undefined)
    ?? fallback;
  return { binding, rootPath, name };
}

/** The picks that open a row, best first: its own copy, then (as on Home) the repository on DAEX Cloud. */
function picksFor(row: HomeProjectRow): QuickPromptProjectPick[] {
  const { rp } = row;
  if (rp.kind !== "remote" || !rp.remote) return [{ kind: "local", rootPath: rp.rootPath }];
  const picks: QuickPromptProjectPick[] = [];
  if (!rp.remote.targetId.startsWith(ACCOUNT_MACHINE_TARGET_PREFIX)) {
    picks.push({ kind: "remote", targetId: rp.remote.targetId, projectId: rp.remote.projectId });
  }
  const gitOriginUrl = rp.gitOriginUrl ?? rp.remote.gitOriginUrl ?? null;
  if (row.kind === "account" && gitOriginUrl) {
    picks.push({
      kind: "cloud",
      binding: adeCloudBinding({
        accountProjectId: row.key,
        displayName: row.group.displayName,
        gitOriginUrl,
        iconDataUrl: row.iconDataUrl,
      }),
    });
  }
  return picks;
}

/** Where the row opens, when that is not this computer. */
function rowPlace(row: HomeProjectRow): string | null {
  const remote = row.rp.kind === "remote" ? row.rp.remote : null;
  if (!remote) return null;
  return remote.targetId.startsWith(ACCOUNT_MACHINE_TARGET_PREFIX) ? BRAND.CLOUD_NAME : remote.runtimeName;
}

function isCurrentRow(row: HomeProjectRow, binding: OpenProjectBinding | null, rootPath: string | null): boolean {
  if (isAdeCloudBinding(binding)) return binding.projectId === row.key;
  return row.group.locations.some(({ summary }) => (
    summary.kind === "remote" && summary.remote
      ? binding?.kind === "remote" && binding.targetId === summary.remote.targetId && binding.projectId === summary.remote.projectId
      : binding?.kind !== "remote" && rootPath != null && summary.rootPath === rootPath
  ));
}

/** A project's icon: the account's, else a folder's own (read once per project). */
function ProjectGlyph({ iconDataUrl, rootPath }: { iconDataUrl: string | null; rootPath: string | null }) {
  const [icon, setIcon] = useState<string | null>(() => (rootPath ? getProjectIconFromCache(rootPath)?.dataUrl ?? null : null));
  useEffect(() => {
    const cached = rootPath ? getProjectIconFromCache(rootPath) : null;
    setIcon(cached?.dataUrl ?? null);
    if (iconDataUrl || !rootPath || cached) return undefined;
    let cancelled = false;
    void window.ade.project.resolveIcon(rootPath).then((next) => {
      setProjectIconCache(rootPath, next);
      if (!cancelled) setIcon(next.dataUrl);
    }, () => undefined);
    return () => {
      cancelled = true;
    };
  }, [iconDataUrl, rootPath]);
  const src = iconDataUrl ?? icon;
  return (
    <span aria-hidden className="inline-flex h-4 w-4 shrink-0 items-center justify-center">
      {src
        ? <img src={src} alt="" draggable={false} className="h-[15px] w-[15px] rounded-[3px] object-contain" />
        : <Folder size={14} className="text-muted-fg" />}
    </span>
  );
}

/** The person's projects, as Home lists them. Mounted only while the menu is open: nothing is read before. */
function ProjectRows({ onPick }: { onPick: (row: HomeProjectRow) => void }) {
  const [recents, setRecents] = useState<readonly RecentProjectSummary[] | null>(null);
  const [remoteSnapshot, setRemoteSnapshot] = useState<RemoteRuntimeConnectionSnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    const onFailed = () => {
      if (!cancelled) setFailed(true);
    };
    void window.ade.project.listRecent().then((rows) => {
      if (!cancelled) setRecents(rows);
    }, onFailed);
    void window.ade.remoteRuntime.getConnectionSnapshot().then((snapshot) => {
      if (!cancelled) setRemoteSnapshot(snapshot);
    }, onFailed);
    return () => {
      cancelled = true;
    };
  }, [attempt]);
  const { list } = useHomeAccountProjects({
    webMode: false,
    recentProjects: recents ?? NO_ROWS,
    recentsLoaded: recents != null || failed,
    webRecents: NO_ROWS,
    webComputers: NO_COMPUTERS,
    webComputersByKey: NO_COMPUTERS,
    remoteSnapshot,
    pendingForgetKeys: NO_KEYS,
  });
  const listed = useMemo(() => [...list.accountRows, ...list.localGroups.flatMap((group) => group.rows)], [list]);
  const names = useProjectRecords(
    useMemo(() => listed.flatMap((row) => homeRowRecordScope(row) ?? []), [listed]),
    null,
    useMemo(() => listed.flatMap((row) => (row.rp.kind !== "remote" && row.rp.rootPath ? [row.rp.rootPath] : [])), [listed]),
  );
  const rows = useMemo(() => {
    const named = withHomeDisplayNames(list, names);
    return [...named.accountRows, ...named.localGroups.flatMap((group) => group.rows)];
  }, [list, names]);
  const current = useCurrentProject();

  if (rows.length === 0 && !failed) {
    return (
      <div className="px-2 py-2 text-[11.5px] text-muted-fg" role="status">
        {recents == null ? QUICK_PROMPT_COPY.projectsLoading : QUICK_PROMPT_COPY.projectsEmpty}
      </div>
    );
  }
  return (
    <>
      {failed ? (
        <DropdownMenu.Item
          className={cn(MENU_ITEM_CLASS, "text-[12px]")}
          onSelect={(event) => {
            event.preventDefault();
            setAttempt((count) => count + 1);
          }}
        >
          <span className="min-w-0 flex-1 truncate text-muted-fg">{QUICK_PROMPT_COPY.projectsFailed}</span>
          <span className="shrink-0">{QUICK_PROMPT_COPY.retry}</span>
        </DropdownMenu.Item>
      ) : null}
      {rows.map((row) => {
        const place = rowPlace(row);
        const isCurrent = isCurrentRow(row, current.binding, current.rootPath);
        const missing = row.rp.kind !== "remote" && !row.rp.exists;
        return (
          <DropdownMenu.Item
            key={`${row.kind}:${row.key}`}
            className={cn(MENU_ITEM_CLASS, "text-[12px]")}
            disabled={missing || picksFor(row).length === 0}
            textValue={row.group.displayName}
            onSelect={() => {
              if (!isCurrent) onPick(row);
            }}
          >
            <ProjectGlyph iconDataUrl={row.iconDataUrl} rootPath={row.rp.kind === "remote" || missing ? null : row.rp.rootPath} />
            <span className="min-w-0 flex-1 truncate">{row.group.displayName}</span>
            {place ? <span className="max-w-[130px] shrink-0 truncate text-[11px] text-muted-fg">{place}</span> : null}
            {isCurrent ? <Check size={12} weight="bold" className="shrink-0 text-accent" aria-label="Current project" /> : null}
          </DropdownMenu.Item>
        );
      })}
    </>
  );
}

/**
 * The project new chats in the pop-up start in, and the menu that changes it.
 * A pick opens the project for the pop-up only: no DAEX window changes.
 */
export function QuickPromptProjectMenu({ onClosed, onPicking }: {
  onClosed: () => void;
  /** True as a pick starts, false when no project opened. */
  onPicking: (picking: boolean) => void;
}) {
  const current = useCurrentProject();
  const [opening, setOpening] = useState<string | null>(null);

  const pick = async (row: HomeProjectRow) => {
    const name = row.group.displayName;
    const bridge = window.ade.quickPrompt?.popup;
    if (!bridge || opening) return;
    setOpening(name);
    onPicking(true);
    try {
      await bridge.pickProject(picksFor(row));
    } catch (failure) {
      onPicking(false);
      showToast({ tone: "error", title: QUICK_PROMPT_COPY.projectOpenFailed(name), message: plainErrorText(failure, "Try again.") });
    } finally {
      setOpening(null);
    }
  };

  const label = opening ? QUICK_PROMPT_COPY.projectOpening(opening) : current.name ?? QUICK_PROMPT_COPY.projectNone;
  return (
    <DropdownMenu.Root modal={false}>
      <SmartTooltip forceEnabled content={{ label: QUICK_PROMPT_COPY.projectLabel, description: QUICK_PROMPT_COPY.projectHint }}>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            data-quick-prompt-project=""
            aria-label={`${QUICK_PROMPT_COPY.projectLabel}: ${label}`}
            disabled={opening != null}
            className="inline-flex h-7 min-w-0 max-w-[240px] items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium text-fg/85 transition-colors hover:bg-fg/[0.07] hover:text-fg data-[state=open]:bg-fg/[0.07]"
          >
            {opening
              ? <CircleNotch size={14} className="shrink-0 animate-spin text-muted-fg" aria-hidden />
              : <ProjectGlyph
                  iconDataUrl={current.binding?.kind === "remote" ? current.binding.iconDataUrl ?? null : null}
                  rootPath={current.binding?.kind === "remote" ? null : current.rootPath}
                />}
            <span className="min-w-0 truncate">{label}</span>
            <CaretDown size={9} weight="bold" className="shrink-0 opacity-60" aria-hidden />
          </button>
        </DropdownMenu.Trigger>
      </SmartTooltip>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          side="bottom"
          align="start"
          sideOffset={6}
          className={cn(POPOVER_SURFACE_CLASS, MENU_SCROLL_CLASS, "w-[320px] p-1 font-sans text-fg/82")}
          style={{ zIndex: Z_LAYERS.popover }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            onClosed();
          }}
        >
          <DropdownMenu.Label className={MENU_LABEL_CLASS}>{QUICK_PROMPT_COPY.projectsTitle}</DropdownMenu.Label>
          <ProjectRows onPick={(row) => void pick(row)} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
