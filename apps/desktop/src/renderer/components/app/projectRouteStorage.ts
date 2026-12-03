import { isMachineScopedSettingsRoute } from "../settings/settingsManifest";

/// Per-surface route memory: each open project tab remembers its last route
/// under `ade:project-route:<bindingKey>` so tab switches replay where the
/// user left off. Shared by ProjectTabHost (read/write on tab swaps) and
/// TopBar (read when routing back to a project from the Chats machine tab).
/// Machine-scoped settings pages (This computer) are never remembered: they
/// describe one computer, not the project, so they are not a start page.
const PROJECT_ROUTE_STORAGE_PREFIX = "ade:project-route:";
const STORED_PROJECT_ROUTE_ROOTS = [
  "/home",
  "/lanes",
  "/files",
  "/work",
  "/prs",
  "/history",
  "/automations",
  "/cto",
  "/settings",
] as const;

export function isProjectRoutePath(pathname: string): boolean {
  return STORED_PROJECT_ROUTE_ROOTS.some(
    (root) => pathname === root || pathname.startsWith(`${root}/`),
  );
}

function projectRouteStorageKey(bindingKey: string): string {
  return `${PROJECT_ROUTE_STORAGE_PREFIX}${bindingKey}`;
}

export function readStoredProjectRoute(bindingKey: string): string | null {
  try {
    const value = window.localStorage.getItem(projectRouteStorageKey(bindingKey));
    if (!value?.startsWith("/")) return null;
    if (value === "/project" || value.startsWith("/project?") || value.startsWith("/project#")) {
      writeStoredProjectRoute(bindingKey, "/work");
      return "/work";
    }
    // Stored before machine pages were excluded: restore the default instead.
    if (isMachineScopedSettingsRoute(value)) {
      writeStoredProjectRoute(bindingKey, "/work");
      return "/work";
    }
    const pathname = value.split(/[?#]/, 1)[0] ?? "";
    if (isProjectRoutePath(pathname)) return value;
    removeStoredProjectRoute(bindingKey);
    return null;
  } catch {
    return null;
  }
}

/** Read the last settings location without accidentally restoring another app tab. */
export function readStoredProjectSettingsRoute(bindingKey: string): string | null {
  const route = readStoredProjectRoute(bindingKey);
  if (!route) return null;
  const pathname = route.split(/[?#]/, 1)[0] ?? "";
  return pathname === "/settings" ? route : null;
}

export function writeStoredProjectRoute(bindingKey: string, route: string): void {
  // A machine page is not the project's start page, so the project keeps the one it had.
  if (isMachineScopedSettingsRoute(route)) return;
  try {
    window.localStorage.setItem(projectRouteStorageKey(bindingKey), route);
  } catch {
    // localStorage can be unavailable in private/test environments.
  }
}

export function removeStoredProjectRoute(bindingKey: string): void {
  try {
    window.localStorage.removeItem(projectRouteStorageKey(bindingKey));
  } catch {
    // localStorage can be unavailable in private/test environments.
  }
}
