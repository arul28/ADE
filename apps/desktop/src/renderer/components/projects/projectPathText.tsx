/**
 * How a project's folder and its last use read in a list (Home, the Projects
 * dialog, Settings › Projects): the path with `~` for a home folder, cut in
 * the middle when long, and a short relative time.
 */

import { abbreviateHome } from "../../lib/pathUtils";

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

