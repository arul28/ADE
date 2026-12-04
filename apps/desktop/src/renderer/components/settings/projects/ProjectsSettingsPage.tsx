import { useEffect, useMemo, useState } from "react";
import { CaretRight, CircleNotch, MagnifyingGlass } from "@phosphor-icons/react";
import { accountProjectOriginUrl, type AccountProjectView } from "../../../../shared/accountProject";
import { BRAND } from "../../../../shared/brand";
import { compareTextInsensitive } from "../../../../shared/formatting";
import {
  buildRepositoryCopies,
  computerCountLabel,
  copyComputers,
  repositoryTabFromAccountProject,
  type CopyComputers,
  type MachineAddress,
  type RepositoryCopy,
} from "../../../../shared/repositoryTab";
import { useProjectRecords } from "../../../lib/useProjectRecords";
import { isWebClientMode } from "../../../lib/webClientMode";
import { ipcErrorMessage } from "../../../lib/format";
import { matchesAllWords, searchWords } from "../../../lib/searchWords";
import { withMachineTimeout } from "../../../state/projectMachines";
import {
  useAccountProjectList,
  useRepositoryCopySources,
  type RepositoryCopySources,
} from "../../../state/useRepositoryCopies";
import { MiddleTruncatedPath, welcomeDisplayPath, welcomeRelativeTime } from "../../projects/projectPathText";
import { removeTargetForCopies } from "../../projects/homeProjectRows";
import { requestRemoveProject } from "../../projects/removeProjectRequest";
import type { StorageCopySize } from "../../../../shared/types/storage";
import { formatMeasuredBytes } from "../storage/storageView";
import { ModernRow, ModernRows, ModernSection } from "../primitives";
import "./projectsSettings.css";

/**
 * Settings › Projects (You): every project on the account, and each one's
 * copies on every computer: where its folder is, which copy is main, when it
 * was last used, the space DAEX keeps for it there, and Remove.
 *
 * The list is the account's (no machine is asked to draw it). A copy's size
 * (its checkout folder, and what DAEX keeps for it) comes from that copy's
 * own machine, which measures it with the project closed. It is read only
 * while its row is open and its machine is online. A DAEX Cloud lane
 * computer is never read, so this page never wakes one. "Last used" is
 * what the machine itself reported (this computer's recents, a connected
 * machine's project list); an offline machine shows when the account last
 * saw the copy.
 */

type ProjectEntry = {
  project: AccountProjectView;
  name: string;
  repository: string;
  copies: RepositoryCopy[];
  computers: CopyComputers;
  /** Lowercase text the search looks in. */
  text: string;
};

function msOf(value: string | number | null | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  const parsed = Date.parse(value ?? "");
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/** When the copy's machine last opened it, as that machine reports it; else when the account last saw it. */
function lastUsedAt(copy: RepositoryCopy, sources: RepositoryCopySources): number | null {
  if (copy.isThisMachine) {
    const recent = sources.thisMachine?.localProjects.find((entry) => entry.kind !== "remote" && entry.rootPath === copy.rootPath);
    return msOf(recent?.lastOpenedAt) ?? copy.lastSeenAt;
  }
  const connection = copy.online ? sources.connections.find((entry) => entry.target.id === copy.machineId) : undefined;
  const row = connection?.projects?.find((entry) =>
    (copy.checkoutId != null && entry.projectId === copy.checkoutId) || entry.rootPath === copy.rootPath);
  return msOf(row?.lastOpenedAt) ?? copy.lastSeenAt;
}

function relative(ms: number | null): string | null {
  return ms ? welcomeRelativeTime(new Date(ms).toISOString()) : null;
}

/** The copy's computer; this computer by its account name too, when the account has one. */
function machineLabel(copy: RepositoryCopy, machineNames: Readonly<Record<string, string>> | undefined): string {
  if (!copy.isThisMachine) return copy.machineName;
  const named = (copy.machineKey ? machineNames?.[copy.machineKey]?.trim() : null) || copy.machineName.trim();
  return /^this computer$/i.test(named) ? named : `${named} (this computer)`;
}

type SizeState =
  | { kind: "reading" }
  | { kind: "ready"; text: string; title: string }
  | { kind: "outdated" }
  | { kind: "failed"; message: string };

/** How long a size read may take on another machine: a cold walk takes seconds. */
const SIZE_READ_TIMEOUT_MS = 30_000;

/**
 * "Repo 1.2 GB · DAEX 3.3 GB", measured by the copy's own machine with the
 * project closed: this computer's main process, or another machine's brain.
 * Null from a machine whose DAEX is too old to measure a copy.
 */
async function readCopySize(pin: MachineAddress): Promise<{ text: string; title: string } | null> {
  let size: StorageCopySize;
  if (pin.kind === "local") {
    const getCopySize = window.ade.project.getCopySize;
    if (typeof getCopySize !== "function") return null;
    size = await getCopySize(pin.rootPath);
  } else {
    const getProjectCopySize = window.ade.remoteRuntime.getProjectCopySize;
    if (typeof getProjectCopySize !== "function") return null;
    const answer = await getProjectCopySize(pin.targetId, pin.projectId);
    if (!answer.supported) return null;
    size = answer.size;
  }
  const repo = formatMeasuredBytes(size.repoBytes, size.repoPartial, size.platform);
  const ade = formatMeasuredBytes(size.adeBytes, size.adePartial, size.platform);
  return {
    text: `Repo ${repo} · ${BRAND.NAME} ${ade}`,
    title: `The checkout folder takes ${repo} (without its ${BRAND.NAME} folder). ${BRAND.NAME} keeps ${ade} for this project there: lanes, chats and caches.`,
  };
}

/**
 * The copy's size on its own machine (the checkout folder, and what DAEX
 * keeps for it), read once through the copy's pin when the row opens. That
 * machine keeps the answer a few minutes, so opening the row again does not
 * walk the folder again. Keyed on the pin's key, so a rebuilt pin does not
 * read again.
 */
function CopySize({ copy }: { copy: RepositoryCopy }) {
  const pin = copy.address;
  const pinKey = pin?.key ?? null;
  const [state, setState] = useState<SizeState>({ kind: "reading" });
  useEffect(() => {
    if (!pin) return undefined;
    let cancelled = false;
    setState({ kind: "reading" });
    const call = readCopySize(pin);
    const timed = copy.isThisMachine ? call : withMachineTimeout(call, copy.machineName, SIZE_READ_TIMEOUT_MS);
    timed.then(
      (size) => {
        if (!cancelled) setState(size ? { kind: "ready", ...size } : { kind: "outdated" });
      },
      (error: unknown) => {
        if (!cancelled) setState({ kind: "failed", message: ipcErrorMessage(error) || "No answer." });
      },
    );
    return () => {
      cancelled = true;
    };
    // The pin's key names the copy; the pin object can be rebuilt with the same key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinKey]);
  if (!pin) return null;
  if (state.kind === "reading") {
    return (
      <span className="ade-projects-size" data-state="reading">
        <CircleNotch size={11} className="animate-spin" aria-hidden />
        Measuring…
      </span>
    );
  }
  if (state.kind === "outdated") return <span className="ade-projects-size">Update {BRAND.NAME} on {copy.machineName} to see its size</span>;
  if (state.kind === "failed") return <span className="ade-projects-size" title={state.message}>Size not available</span>;
  return <span className="ade-projects-size" title={state.title}>{state.text}</span>;
}

function CopyRow({
  entry,
  copy,
  sources,
  webMode,
}: {
  entry: ProjectEntry;
  copy: RepositoryCopy;
  sources: RepositoryCopySources;
  webMode: boolean;
}) {
  const lastUsed = relative(lastUsedAt(copy, sources));
  const seen = relative(copy.lastSeenAt);
  // Only a copy this client can reach is read or removed; DAEX Cloud lane computers are listed, never called.
  const reachable = copy.online && copy.address != null && !copy.isAdeCloud;
  let status: string;
  if (copy.isAdeCloud) status = seen ? `${BRAND.CLOUD_NAME} lane computer, last seen ${seen}` : `${BRAND.CLOUD_NAME} lane computer`;
  else if (!copy.online) status = seen ? `Offline, last seen ${seen}` : "Offline";
  else if (!copy.address) status = "The folder is missing on this computer";
  else status = lastUsed ? `Last used ${lastUsed}` : "Online";
  const removable = reachable && !webMode;
  return (
    <ModernRow
      leading={<span className="kit-dot" data-state={reachable ? "ok" : undefined} aria-hidden style={{ flexShrink: 0 }} />}
      title={(
        <span className="ade-projects-copy-title">
          <span className="ade-projects-ellipsis" title={copy.machineName}>{machineLabel(copy, sources.machineNames)}</span>
          {copy.isMain ? <span className="kit-tag" data-tone="accent">Main</span> : null}
        </span>
      )}
      hint={(
        <span className="ade-projects-copy-hint">
          <code className="ade-projects-path">
            <MiddleTruncatedPath path={welcomeDisplayPath(copy.rootPath)} title={copy.rootPath} />
          </code>
          <span className="ade-projects-copy-meta">
            <span>{status}</span>
            {reachable && !webMode ? <CopySize copy={copy} /> : null}
          </span>
        </span>
      )}
      control={removable ? (
        <button
          type="button"
          className="ade-modern-btn"
          onClick={() => requestRemoveProject({
            kind: "target",
            ...removeTargetForCopies({
              key: entry.project.id,
              displayName: entry.name,
              gitOriginUrl: entry.copies.find((candidate) => candidate.gitOriginUrl)?.gitOriginUrl ?? accountProjectOriginUrl(entry.project),
              copies: entry.copies.filter((candidate) => !candidate.isAdeCloud),
              accountProjectId: entry.project.id,
              current: copy,
            }),
          })}
        >
          Remove…
        </button>
      ) : undefined}
    />
  );
}

function ProjectRow({
  entry,
  open,
  onToggle,
  sources,
  webMode,
}: {
  entry: ProjectEntry;
  open: boolean;
  onToggle: () => void;
  sources: RepositoryCopySources;
  webMode: boolean;
}) {
  const { computers, copies } = entry;
  // A computer can hold more than one copy (and DAEX Cloud lane computers are listed but not counted), so say both.
  const where = copies.length > computers.count
    ? `${copies.length} copies on ${computerCountLabel(computers.count)}`
    : `On ${computerCountLabel(computers.count)}`;
  const summary = computers.count === 0
    ? "No copy on any computer"
    : `${where}${computers.reachableCount < computers.count ? `, ${computers.reachableCount} online` : ""}`;
  return (
    <div className="ade-projects-row" data-open={open ? "true" : undefined}>
      <button type="button" className="ade-projects-row-head" aria-expanded={open} onClick={onToggle}>
        <CaretRight size={11} weight="bold" className="ade-projects-caret" aria-hidden />
        <span className="ade-projects-row-text">
          <span className="ade-projects-row-name">{entry.name}</span>
          <span className="ade-projects-row-repo">{entry.repository}</span>
        </span>
        <span className="ade-projects-row-count">{summary}</span>
      </button>
      {open ? (
        <div className="ade-projects-copies">
          {entry.copies.length === 0 ? (
            <p className="ade-modern-muted">No computer has a folder of this project. Open it from Home to add one.</p>
          ) : (
            <ModernRows>
              {entry.copies.map((copy) => (
                <CopyRow key={`${copy.machineId}\n${copy.rootPath}`} entry={entry} copy={copy} sources={sources} webMode={webMode} />
              ))}
            </ModernRows>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function ProjectsSettingsPage() {
  const webMode = isWebClientMode();
  const list = useAccountProjectList();
  const sources = useRepositoryCopySources(true);
  const projects = list.state === "ready" ? list.projects : null;
  const scopes = useMemo(() => (projects ?? []).map((project) => project.repoKey), [projects]);
  const names = useProjectRecords(scopes, null);
  const [query, setQuery] = useState("");
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => new Set());

  const entries = useMemo((): ProjectEntry[] => (projects ?? []).map((project) => {
    const copies = buildRepositoryCopies(repositoryTabFromAccountProject(project), { ...sources, accountCopies: project.copies });
    const name = names.byScope.get(project.repoKey) ?? project.name;
    const repository = `${project.owner}/${project.name}`;
    const text = [name, repository, ...copies.flatMap((copy) => [copy.rootPath, welcomeDisplayPath(copy.rootPath), copy.machineName])]
      .join("\n")
      .toLowerCase();
    return { project, name, repository, copies, computers: copyComputers(copies), text };
  }).sort((left, right) => compareTextInsensitive(left.name, right.name)), [names, projects, sources]);

  const words = searchWords(query);
  const shown = words.length === 0 ? entries : entries.filter((entry) => matchesAllWords(entry.text, words));

  const toggle = (id: string) => setOpenIds((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  return (
    <ModernSection
      group="Projects"
      anchor="projects-list"
      title="On your account"
      hint={projects
        ? `${projects.length} ${projects.length === 1 ? "project" : "projects"} on your account. Open one to see its copies on each computer.`
        : "The projects on your account, and their copies on each computer."}
    >
      {list.state === "signed_out" ? (
        <p className="ade-modern-muted">Sign in to see the projects on your account.</p>
      ) : !projects ? (
        <p className="ade-modern-muted">Reading your projects…</p>
      ) : projects.length === 0 ? (
        <p className="ade-modern-muted">No projects on your account yet. Add one from Home.</p>
      ) : (
        <div className="ade-projects-page">
          <label className="ade-projects-search">
            <MagnifyingGlass size={13} aria-hidden />
            <input
              className="kit-input"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && query) {
                  event.stopPropagation();
                  setQuery("");
                }
              }}
              placeholder="Search by name, repository, folder or computer"
              aria-label="Search projects"
              spellCheck={false}
            />
          </label>
          {shown.length === 0 ? (
            <p className="ade-modern-muted">Nothing matches “{query.trim()}”.</p>
          ) : (
            <div className="ade-projects-list">
              {shown.map((entry) => (
                <ProjectRow
                  key={entry.project.id}
                  entry={entry}
                  open={openIds.has(entry.project.id)}
                  onToggle={() => toggle(entry.project.id)}
                  sources={sources}
                  webMode={webMode}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </ModernSection>
  );
}
