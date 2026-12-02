import { useEffect, useRef, useState } from "react";
import { logRendererDebugEvent } from "./debugLog";
import { isAdeAvailable } from "./adeAvailability";

import {
  decideProjectRecordName,
  decodeProjectRecordIcon,
  PROJECT_RECORD_ICON_KEY,
  PROJECT_RECORD_NAME_KEY,
} from "../../shared/projectRecord";
import type { ProjectDisplayNames } from "../../shared/types/projectDisplayName";

/** Window event a display-name change fires, so every surface that shows names reads them again. */
export const PROJECT_DISPLAY_NAME_CHANGED_EVENT = "ade:project-display-name-changed";

export function announceProjectDisplayNameChanged(): void {
  window.dispatchEvent(new Event(PROJECT_DISPLAY_NAME_CHANGED_EVENT));
}

export type ProjectRecordNames = {
  /** Shared names by repository scope (`repo:…`). */
  byScope: ReadonlyMap<string, string>;
  /** This computer's own names, by folder: shown while the account holds no value. */
  byRoot: ReadonlyMap<string, string>;
  /** Repository scopes whose name someone cleared: final, so the folder's name shows, not this computer's. */
  cleared: ReadonlySet<string>;
  /** The account's custom icon (a data URL) by repository scope; read only when icons are watched. */
  iconsByScope: ReadonlyMap<string, string>;
  /** Repository scopes whose shared icon someone removed: no icon, not a cached one. */
  clearedIcons: ReadonlySet<string>;
};

const EMPTY: ProjectRecordNames = {
  byScope: new Map(),
  byRoot: new Map(),
  cleared: new Set(),
  iconsByScope: new Map(),
  clearedIcons: new Set(),
};

function isEmpty(names: ProjectRecordNames): boolean {
  return names.byScope.size === 0 && names.byRoot.size === 0 && names.cleared.size === 0
    && names.iconsByScope.size === 0 && names.clearedIcons.size === 0;
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((entry) => b.has(entry));
}

function sameMap(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  return a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);
}

/**
 * The shared project record (`shared/projectRecord.ts`) for the project tabs:
 * the display name of each repository, and a call when a repository's shared
 * icon changes on another machine, so the tab can ask for its icon again.
 *
 * Names are read by the desktop main process (`project.readDisplayNames`),
 * which also reads the repository's other addresses this computer proved (a
 * renamed repository), and this computer's own names of folders with no
 * repository. The hosted web client has no such call and reads each
 * repository's own address through `accountSettings`.
 *
 * The icons themselves are resolved where the files are (the desktop main
 * process for this computer, the host for another machine), and both apply
 * the record. Read once when the set of repositories changes, again on each
 * `accountSettings.onChanged` (the store pulled rows another machine wrote)
 * and after a name changes here. No timer, no poll.
 */
export function useProjectRecords(
  scopes: readonly string[],
  /** Null: names only (no icon reads). */
  onIconChanged: ((scope: string) => void) | null,
  roots: readonly string[] = [],
): ProjectRecordNames {
  const scopesKey = [...new Set(scopes)].sort().join("\n");
  const rootsKey = [...new Set(roots)].sort().join("\n");
  const [names, setNames] = useState<ProjectRecordNames>(EMPTY);
  const onIconChangedRef = useRef(onIconChanged);
  onIconChangedRef.current = onIconChanged;
  const watchIcons = onIconChanged !== null;
  // The last icon value seen per repository, as JSON. Kept across scope
  // changes so a tab that closes and reopens does not count as a change.
  const lastIconRef = useRef(new Map<string, string>());

  useEffect(() => {
    const api = typeof window === "undefined" ? undefined : window.ade?.accountSettings;
    const project = typeof window === "undefined" ? undefined : window.ade?.project;
    // The hosted web client has no main process: its stand-in call rejects.
    const readNames = project?.readDisplayNames;
    const readDisplayNames = isAdeAvailable(readNames) ? readNames : null;
    const canRead = Boolean(scopesKey && (readDisplayNames || api?.get)) || Boolean(rootsKey && readDisplayNames);
    if (!canRead) {
      setNames((current) => (isEmpty(current) ? current : EMPTY));
      return;
    }
    const list = scopesKey ? scopesKey.split("\n") : [];
    const rootList = rootsKey ? rootsKey.split("\n") : [];
    let cancelled = false;
    let generation = 0;
    const load = async (fromChange: boolean): Promise<void> => {
      const run = ++generation;
      const [icons, read] = await Promise.all([
        api?.get && watchIcons ? Promise.all(list.map(async (scope) => ({ scope, icon: await api.get({ scope, key: PROJECT_RECORD_ICON_KEY }) }))) : Promise.resolve([]),
        readDisplayNames
          ? readDisplayNames({ scopes: list, roots: rootList })
          : api?.get
            ? Promise.all(list.map(async (scope) => {
              const name = await api.get({ scope, key: PROJECT_RECORD_NAME_KEY });
              return { scope, ok: name.ok, decision: name.ok ? decideProjectRecordName([scope], () => name.value) : null };
            })).then((rows): ProjectDisplayNames => ({
              byScope: Object.fromEntries(rows.flatMap((row) => (row.decision?.state === "name" ? [[row.scope, row.decision.name] as const] : []))),
              byRoot: {},
              unreadScopes: rows.filter((row) => !row.ok).map((row) => row.scope),
              clearedScopes: rows.filter((row) => row.decision?.state === "none").map((row) => row.scope),
            }))
            : Promise.resolve<ProjectDisplayNames>({ byScope: {}, byRoot: {} }),
      ]);
      if (cancelled || run !== generation) return;
      const iconsByScope = new Map<string, string>();
      const clearedIcons = new Set<string>();
      const unreadIconScopes: string[] = [];
      for (const { scope, icon } of icons) {
        if (!icon.ok) {
          unreadIconScopes.push(scope);
          continue;
        }
        const decoded = decodeProjectRecordIcon(icon.value);
        if (decoded.state === "custom") iconsByScope.set(scope, decoded.dataUrl);
        else if (decoded.state === "none") clearedIcons.add(scope);
        const seen = JSON.stringify(icon.value ?? null);
        const previous = lastIconRef.current.get(scope);
        lastIconRef.current.set(scope, seen);
        if (fromChange && previous !== undefined && previous !== seen) onIconChangedRef.current?.(scope);
      }
      setNames((current) => {
        const byScope = new Map(Object.entries(read.byScope));
        const cleared = new Set(read.clearedScopes ?? []);
        // A repository whose name couldn't be read now keeps the name it shows.
        for (const scope of read.unreadScopes ?? []) {
          const shown = current.byScope.get(scope);
          if (shown !== undefined) byScope.set(scope, shown);
          if (current.cleared.has(scope)) cleared.add(scope);
        }
        // A repository whose icon couldn't be read now keeps the icon it shows.
        for (const scope of unreadIconScopes) {
          const shown = current.iconsByScope.get(scope);
          if (shown !== undefined) iconsByScope.set(scope, shown);
          if (current.clearedIcons.has(scope)) clearedIcons.add(scope);
        }
        const next: ProjectRecordNames = { byScope, byRoot: new Map(Object.entries(read.byRoot)), cleared, iconsByScope, clearedIcons };
        return sameMap(current.byScope, next.byScope) && sameMap(current.byRoot, next.byRoot) && sameSet(current.cleared, next.cleared)
          && sameMap(current.iconsByScope, next.iconsByScope) && sameSet(current.clearedIcons, next.clearedIcons)
          ? current
          : next;
      });
    };
    // A failed read keeps the names shown now; the next change reads again.
    const logFailure = (error: unknown) => logRendererDebugEvent("project_records.read_failed", { error: error instanceof Error ? error.message : String(error) });
    void load(false).catch(logFailure);
    const stop = typeof api?.onChanged === "function"
      ? api.onChanged(() => void load(true).catch(logFailure))
      : null;
    const onNameChanged = () => void load(true).catch(logFailure);
    window.addEventListener(PROJECT_DISPLAY_NAME_CHANGED_EVENT, onNameChanged);
    return () => {
      cancelled = true;
      stop?.();
      window.removeEventListener(PROJECT_DISPLAY_NAME_CHANGED_EVENT, onNameChanged);
    };
  }, [scopesKey, rootsKey, watchIcons]);

  return names;
}
