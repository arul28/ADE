import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import {
  ArrowsClockwise,
  Eye,
  Folder,
  GitMerge,
  PushPin,
  X,
} from "@phosphor-icons/react";
import {
  isAccountNoCopyLocation,
  welcomeProjectMachineName,
  type RecentProjectLocation,
} from "../app/projectTabGrouping";
import {
  type WebMachineStatus,
} from "../../webclient/workspace/webWorkspaceModel";
import { WorktreeBadge } from "./WorktreeBadge";
import { computerCountLabel, computerReachLabel, type CopyComputers } from "../../../shared/repositoryTab";
import { AnchoredMenu } from "../ui/AnchoredMenu";
import { Z_LAYERS } from "../ui/zLayers";
import { subscribeProjectIcon } from "../../lib/projectIconCache";
import { deriveIconAccentColor } from "../../lib/iconAccent";
import { abbreviateHome } from "../../lib/pathUtils";
import type {
  ProjectIcon,
  RecentProjectSummary,
  RemoteRuntimeConnectionState,
} from "../../../shared/types";

// ---------------------------------------------------------------------------
// The recents-row chrome for the welcome page.
//
// Split out of ProjectWelcomePage because none of it reads that page's state:
// every export here is driven entirely by its props, which is what makes the
// welcome page's own body readable as page logic rather than row markup.
// Styling lives in `ProjectWelcomePage.css` (theme tokens only).
// ---------------------------------------------------------------------------

export function ProjectIconArtwork({
  dataUrl,
  fallback,
  onAccentColor,
}: {
  dataUrl: string | null | undefined;
  fallback: ReactNode;
  // Reports the icon's sampled accent color (or null) so the row can tint its
  // tile to match the logo. Fires null until an icon resolves.
  onAccentColor?: (color: string | null) => void;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [dataUrl]);

  useEffect(() => {
    let cancelled = false;
    if (!dataUrl || failed) {
      onAccentColor?.(null);
      return () => {
        cancelled = true;
      };
    }
    deriveIconAccentColor(dataUrl)
      .then((color) => {
        if (!cancelled) onAccentColor?.(color);
      })
      .catch(() => {
        if (!cancelled) onAccentColor?.(null);
      });
    return () => {
      cancelled = true;
    };
  }, [dataUrl, failed, onAccentColor]);

  if (dataUrl && !failed) {
    return (
      <img
        src={dataUrl}
        alt=""
        draggable={false}
        onError={() => setFailed(true)}
        style={{
          width: 28,
          height: 28,
          borderRadius: 6,
          objectFit: "contain",
        }}
      />
    );
  }

  return <>{fallback}</>;
}

function RecentProjectIcon({
  rootPath,
  onAccentColor,
  onResolved,
}: {
  rootPath: string;
  onAccentColor?: (color: string | null) => void;
  onResolved?: (hasArtwork: boolean) => void;
}) {
  const [icon, setIcon] = useState<ProjectIcon | null>(null);
  const [iconVersion, setIconVersion] = useState(0);

  // A new icon chosen from a project menu shows here at once.
  useEffect(
    () => subscribeProjectIcon(rootPath, () => setIconVersion((version) => version + 1)),
    [rootPath],
  );

  useEffect(() => {
    let cancelled = false;
    setIcon(null);
    window.ade.project
      .resolveIcon(rootPath)
      .then((nextIcon) => {
        if (!cancelled) setIcon(nextIcon);
      })
      .catch(() => {
        if (!cancelled) setIcon(null);
      });
    return () => {
      cancelled = true;
    };
  }, [rootPath, iconVersion]);

  useEffect(() => {
    onResolved?.(Boolean(icon?.dataUrl));
  }, [icon?.dataUrl, onResolved]);

  return (
    <ProjectIconArtwork
      dataUrl={icon?.dataUrl}
      fallback={<Folder size={14} weight="regular" />}
      onAccentColor={onAccentColor}
    />
  );
}

export type WebRowChrome = {
  status: WebMachineStatus;
  connectStage: string | null;
  /** The catalog behind this row is cached, waiting on live data. */
  stale: boolean;
};

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/**
 * A path as a person reads it: home folders become `~`, on this machine and on
 * others. `abbreviateHome` only knows this process's HOME (and the renderer
 * often has none), and a remote machine's home is never ours, so a user-home
 * prefix is recognised by shape as a fallback. Display only — the full path
 * stays in the tooltip.
 */
export function welcomeDisplayPath(rootPath: string): string {
  const abbreviated = abbreviateHome(rootPath);
  if (abbreviated !== rootPath) return abbreviated;
  const normalized = rootPath.replace(/\\/g, "/");
  const home = normalized.match(/^(?:\/Users|\/home)\/[^/]+(\/.*)?$/)
    ?? normalized.match(/^[A-Za-z]:\/Users\/[^/]+(\/.*)?$/);
  if (home) return `~${home[1] ?? ""}`;
  return rootPath;
}

/**
 * Middle truncation: the last two folder names survive ("…/cto-rebuild/demo-project"),
 * the parent path gives way. The full path is the hover.
 */
export function MiddleTruncatedPath({ path, title }: { path: string; title: string }) {
  const trimmed = path.replace(/[\\/]+$/, "");
  const lastCut = (value: string) => Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"));
  const last = lastCut(trimmed);
  const parent = last > 0 ? lastCut(trimmed.slice(0, last)) : -1;
  // The separator leads the tail, so a clipped head reads "~/Projects/…/parent/ADE".
  const cut = parent > 0 ? parent : last;
  const head = cut > 0 ? trimmed.slice(0, cut) : "";
  const tail = cut > 0 ? trimmed.slice(cut) : trimmed;
  return (
    <span className="ade-welcome-path" title={title}>
      <span>{head}</span>
      <span>{tail}</span>
    </span>
  );
}

/** "just now", "12m ago", "3h ago", "5d ago", then a calendar date. */
export function welcomeRelativeTime(iso: string | null, nowMs = Date.now()): string | null {
  if (!iso) return null;
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return null;
  const delta = Math.max(0, nowMs - ts);
  const minutes = Math.floor(delta / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const date = new Date(ts);
  const sameYear = date.getFullYear() === new Date(nowMs).getFullYear();
  return date.toLocaleDateString(undefined, sameYear
    ? { month: "short", day: "numeric" }
    : { month: "short", day: "numeric", year: "numeric" });
}

// ---------------------------------------------------------------------------
// Machines
// ---------------------------------------------------------------------------

type DotState = "online" | "busy" | "available" | "offline";

function locationDotState(
  location: RecentProjectLocation,
  isPrimary: boolean,
  web: WebRowChrome | null,
): DotState {
  if (location.summary.exists === false) return "offline";
  if (location.summary.kind !== "remote") return "online";
  if (web && isPrimary) {
    if (web.status === "live") return "online";
    if (web.status === "connecting") return "busy";
    if (web.status === "available") return "available";
    return "offline";
  }
  if (location.connectionState === "connected") return "online";
  if (location.connectionState === "connecting") return "busy";
  return "offline";
}

const DOT_LABEL: Record<DotState, string> = {
  online: "online",
  busy: "connecting",
  available: "available",
  offline: "offline",
};

function machineLocationKey(location: RecentProjectLocation): string {
  return `${location.machineId}:${location.recentKey ?? location.summary.rootPath}`;
}

/**
 * The machines that have this project, as one quiet chip: a monitor glyph and
 * "3 machines", with a dot that is green while any of them is online. Nothing
 * when the project lives only on this machine — the common case says nothing.
 * The chip opens a small list of every machine and its state. It is a list,
 * not a switch: opening the row opens the project, with every machine's work.
 */
function ProjectMachineStack({
  locations,
  primary,
  web,
  computers,
  onShowCopies,
  namedByGroup = false,
}: {
  locations: readonly RecentProjectLocation[];
  primary: RecentProjectLocation;
  web: WebRowChrome | null;
  /** The shared count (`copyComputers`) of an account project; the chip shows it. */
  computers?: CopyComputers | null;
  /** An account project: the chip opens its copies menu (the top bar's), not this list. */
  onShowCopies?: (anchor: { x: number; y: number }) => void;
  /** The row sits under an "Only on <computer>" heading: one location needs no chip. */
  namedByGroup?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  if (locations.length === 0) return null;
  // An account project shows its computers whenever it has a copy anywhere,
  // one computer included: the chip is the way to its copies.
  // Only reachable computers count: an offline own computer is hidden, as in every tab.
  if (computers) {
    if (computers.reachableCount === 0) return null;
  } else if (locations.length === 1 && (namedByGroup || locations[0]!.summary.kind !== "remote" || isAccountNoCopyLocation(locations[0]!.summary))) {
    return null;
  }
  const ordered = [
    ...locations.filter((location) => location.summary.kind !== "remote"),
    ...locations.filter((location) => location.summary.kind === "remote"),
  ];
  const entries = ordered.flatMap((location) => {
    const name = welcomeProjectMachineName(location);
    const dot = locationDotState(location, location === primary, web);
    // An offline computer is hidden; a missing folder on a reachable one still shows.
    if (dot === "offline" && location.summary.exists !== false) return [];
    return [{ location, name, dot }];
  });
  if (!computers && entries.length === 0) return null;
  const online = entries.filter((entry) => entry.dot === "online").length;
  const summary = entries.map((entry) => `${entry.name} · ${DOT_LABEL[entry.dot]}`).join("\n");
  // Reachable computers only: an offline own computer is hidden.
  const count = computers?.reachableCount ?? entries.length;
  const reachable = computers ? computers.reachable : online > 0;
  return (
    <div className="ade-welcome-machines" data-ade-project-machines="true">
      <button
        ref={chipRef}
        type="button"
        className="ade-welcome-machines-chip"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={computerReachLabel({ count, reachableCount: computers ? computers.reachableCount : online })}
        title={summary}
        onClick={(event) => {
          // The row behind opens the project; the chip only shows its copies.
          event.stopPropagation();
          if (onShowCopies) {
            const rect = event.currentTarget.getBoundingClientRect();
            onShowCopies({ x: rect.left, y: rect.bottom + 4 });
            return;
          }
          setOpen((value) => !value);
        }}
      >
        <span className="kit-dot" data-state={reachable ? "ok" : undefined} aria-hidden />
        {computerCountLabel(count)}
      </button>
      {/* Portalled so the recents list's scroll area cannot clip it; closes on
          an outside press or Escape. */}
      <AnchoredMenu
        open={open}
        anchorRef={chipRef}
        onClose={() => setOpen(false)}
        placement="bottom-end"
        offset={6}
        zIndex={Z_LAYERS.popover}
        className="ade-welcome-machines-menu"
        role="menu"
        aria-label="Computers with a copy"
      >
        {entries.map(({ location, name, dot }) => {
          const missing = location.summary.exists === false;
          return (
            <button
              key={machineLocationKey(location)}
              type="button"
              role="menuitem"
              className="ade-welcome-machines-item"
              // A list, not a choice: reachable by keyboard, inert when pressed.
              // The press stops here: React carries it through the portal to
              // the row, which would open the project.
              aria-disabled="true"
              onClick={(event) => event.stopPropagation()}
            >
              <span className="kit-dot" data-state={dot === "online" ? "ok" : dot === "busy" ? "warn" : undefined} aria-hidden />
              <span className="ade-welcome-machines-name">{name}</span>
              <span className="ade-welcome-machines-state">{missing ? "folder missing" : DOT_LABEL[dot]}</span>
            </button>
          );
        })}
      </AnchoredMenu>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Row
// ---------------------------------------------------------------------------

// A single recents row: project icon, name and path on the left (the open
// button), machines and time on the right. Offline remote rows are dimmed
// with a Reconnect affordance; an in-flight connect replaces the path line.
export function RecentProjectRow({
  rp,
  connectionState,
  isOpen,
  isForgetting,
  busy = false,
  onOpen,
  onTogglePin,
  onForget,
  onMerge,
  onContextMenu,
  primary,
  locations,
  lastActiveAt,
  web = null,
  removeLabel,
  restores = false,
  repository = null,
  computers = null,
  iconDataUrl = null,
  local = true,
  onShowCopies,
  namedByGroup = false,
}: {
  rp: RecentProjectSummary;
  connectionState: RemoteRuntimeConnectionState | null;
  isOpen: boolean;
  isForgetting: boolean;
  /** Another row is being opened — this one waits its turn, silently. */
  busy?: boolean;
  onOpen: () => void;
  /** Absent when this computer has no recent of the project to pin. */
  onTogglePin?: () => void;
  onForget: () => void;
  /** The X button's label; it names what the X does. */
  removeLabel?: string;
  /** A row hidden from this list: the button shows it again instead of removing it. */
  restores?: boolean;
  /** `owner/name` of an account project: the subtitle. A local folder shows its path. */
  repository?: string | null;
  /** The shared computer count of an account project. */
  computers?: CopyComputers | null;
  /** The project's icon from any source; kept while its computer is offline. */
  iconDataUrl?: string | null;
  /** A folder that is no account project (recents behavior: Reconnect, path). */
  local?: boolean;
  /** An account project: its computers chip opens the copies menu. */
  onShowCopies?: (anchor: { x: number; y: number }) => void;
  /** Under an "Only on <computer>" heading, which already names the computer. */
  namedByGroup?: boolean;
  onMerge?: () => void;
  /** Opens the project's right-click menu. */
  onContextMenu?: (event: ReactMouseEvent) => void;
  primary: RecentProjectLocation;
  locations: readonly RecentProjectLocation[];
  lastActiveAt: string | null;
  /** Present only on the hosted client, where every row is a machine's repo. */
  web?: WebRowChrome | null;
}) {
  const [accentColor, setAccentColor] = useState<string | null>(null);
  const [localArtwork, setLocalArtwork] = useState(false);
  const isRemote = rp.kind === "remote" && Boolean(rp.remote);
  const connecting = connectionState === "connecting";
  const parked = connectionState === "parked";
  // Remote rows are "offline" until their target reports a live connection. On
  // web, a machine that is merely dialable is not dimmed — it opens on click.
  // An account project with no copy is not offline: it opens its tab, where
  // a copy can be added.
  const noCopy = !web && isAccountNoCopyLocation(rp);
  // An account project always opens (its tab waits for a computer when none
  // is reachable), so it is never dimmed and never says "Reconnect".
  const offline = !local
    ? false
    : web ? web.status === "offline" : isRemote && !noCopy && connectionState !== "connected";
  const projectIconDataUrl = iconDataUrl ?? locations
    .map((location) => location.summary.remote?.iconDataUrl ?? null)
    .find((dataUrl): dataUrl is string => Boolean(dataUrl)) ?? null;
  const localIconRootPath = locations.find(
    (location) => location.summary.kind !== "remote",
  )?.summary.rootPath ?? null;
  const hasArtwork = Boolean(projectIconDataUrl) || localArtwork;
  // Pin / forget / merge are desktop-recents operations; the hosted client's
  // list is the machines' own catalogs, which it does not own.
  const showRowActions = !connecting && !web;
  const displayPath = welcomeDisplayPath(rp.rootPath);
  const relative = welcomeRelativeTime(lastActiveAt);
  const busyLine = web?.connectStage ?? (connecting && !web ? "Reconnecting…" : null);

  return (
    <div
      className="ade-welcome-row"
      data-onboarding-anchor="project-row"
      data-ade-stale={web?.stale ? "true" : undefined}
      data-open={isOpen ? "true" : undefined}
      data-dim={!busy && offline ? "true" : undefined}
      data-busy={busy ? "true" : undefined}
      data-has-actions={showRowActions ? "true" : undefined}
      // The time and machine column is part of the row's hit area; its own
      // buttons (machine avatars, row actions) stop propagation.
      onClick={(event) => {
        if (busy) return;
        if ((event.target as HTMLElement).closest("button")) return;
        onOpen();
      }}
      onContextMenu={onContextMenu}
    >
      <button
        type="button"
        className="ade-welcome-row-main"
        data-tour="project.recentProject"
        data-welcome-row="true"
        onClick={onOpen}
        disabled={busy}
        aria-current={isOpen ? "page" : undefined}
      >
        <span
          className="ade-welcome-row-icon"
          data-fallback={hasArtwork ? undefined : "true"}
          style={accentColor ? ({ "--row-tint": accentColor } as CSSProperties) : undefined}
        >
          {projectIconDataUrl ? (
            <ProjectIconArtwork
              dataUrl={projectIconDataUrl}
              fallback={<Folder size={14} weight="regular" />}
              onAccentColor={setAccentColor}
            />
          ) : localIconRootPath ? (
            <RecentProjectIcon
              rootPath={localIconRootPath}
              onAccentColor={setAccentColor}
              onResolved={setLocalArtwork}
            />
          ) : (
            <Folder size={14} weight="regular" />
          )}
        </span>
        <span className="ade-welcome-row-text">
          <span className="ade-welcome-row-name">
            <span>{rp.displayName}</span>
            {!isRemote && rp.worktreeOf ? (
              <WorktreeBadge worktreeOf={rp.worktreeOf} />
            ) : null}
            {rp.pinned ? (
              <PushPin
                className="ade-welcome-row-pin"
                size={11}
                weight="fill"
                aria-label="Pinned"
              />
            ) : null}
          </span>
          {busyLine ? (
            <span className="ade-welcome-row-sub" data-tone="busy">
              <ArrowsClockwise size={11} weight="bold" className="ade-welcome-spin" />
              {busyLine}
            </span>
          ) : (
            <span className="ade-welcome-row-sub">
              {repository
                ? <span className="ade-welcome-row-repo" title={noCopy ? "No copy on any computer yet" : repository}>{repository}</span>
                : noCopy ? "No copy on any computer yet" : <MiddleTruncatedPath path={displayPath} title={rp.rootPath} />}
            </span>
          )}
        </span>
      </button>

      <div className="ade-welcome-row-aside">
        <ProjectMachineStack
          locations={locations}
          primary={primary}
          web={web}
          computers={computers}
          onShowCopies={onShowCopies}
          namedByGroup={namedByGroup}
        />
        <div className="ade-welcome-row-top">
          {isOpen ? (
            <span className="ade-welcome-row-open">
              <span aria-hidden className="kit-dot" data-state="accent" />
              Open
            </span>
          ) : !web && offline && !connecting ? (
            <span className="ade-welcome-row-status">
              <ArrowsClockwise size={11} weight="bold" />
              {parked ? "Resume" : "Reconnect"}
            </span>
          ) : relative ? (
            <span className="ade-welcome-row-time" title={lastActiveAt ?? undefined}>
              {relative}
            </span>
          ) : <span />}
          {showRowActions ? (
            <div className="ade-welcome-row-actions">
              {onMerge && rp.worktreeOf ? (
                <button
                  type="button"
                  className="ade-welcome-icon-button"
                  aria-label={`Merge into ${rp.worktreeOf.displayName} as a lane…`}
                  title={`Merge into ${rp.worktreeOf.displayName} as a lane…`}
                  onClick={(event) => {
                    event.stopPropagation();
                    onMerge();
                  }}
                >
                  <GitMerge size={13} weight="bold" />
                </button>
              ) : null}
              {onTogglePin ? <button
                type="button"
                className="ade-welcome-icon-button"
                aria-label={
                  rp.pinned
                    ? `Unpin ${rp.displayName}`
                    : `Pin ${rp.displayName} to top`
                }
                aria-pressed={rp.pinned ? true : false}
                title={rp.pinned ? "Unpin" : "Pin to top"}
                onClick={(event) => {
                  event.stopPropagation();
                  onTogglePin();
                }}
              >
                <PushPin size={13} weight={rp.pinned ? "fill" : "regular"} />
              </button> : null}
              <button
                type="button"
                className="ade-welcome-icon-button"
                data-danger={restores ? undefined : "true"}
                aria-label={removeLabel ?? `Remove ${rp.displayName} from this list`}
                title={removeLabel ?? "Remove from this list"}
                disabled={isForgetting}
                onClick={(event) => {
                  event.stopPropagation();
                  onForget();
                }}
              >
                {restores ? <Eye size={13} weight="bold" /> : <X size={13} weight="bold" />}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
