import { useEffect, useRef, useState } from "react";
import { logRendererDebugEvent } from "./debugLog";
import { isAdeAvailable } from "./adeAvailability";

import {
  decodeProjectRecordName,
  PROJECT_RECORD_ICON_KEY,
  PROJECT_RECORD_NAME_KEY,
} from "../../shared/projectRecord";

/** Window event a display-name change fires, so every surface that shows names reads them again. */
export const PROJECT_DISPLAY_NAME_CHANGED_EVENT = "ade:project-display-name-changed";

export function announceProjectDisplayNameChanged(): void {
  window.dispatchEvent(new Event(PROJECT_DISPLAY_NAME_CHANGED_EVENT));
}

export type ProjectRecordNames = {
  /** Shared names by repository scope (`repo:…`). */
  byScope: ReadonlyMap<string, string>;
  /** This computer's own names, by folder (a project with no repository). */
  byRoot: ReadonlyMap<string, string>;
};

const EMPTY: ProjectRecordNames = { byScope: new Map(), byRoot: new Map() };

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
      setNames((current) => (current.byScope.size === 0 && current.byRoot.size === 0 ? current : EMPTY));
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
              return [scope, name.ok ? decodeProjectRecordName(name.value) : null] as const;
            })).then((rows) => ({
              byScope: Object.fromEntries(rows.filter((row): row is readonly [string, string] => Boolean(row[1]))),
              byRoot: {},
            }))
            : Promise.resolve({ byScope: {}, byRoot: {} }),
      ]);
      if (cancelled || run !== generation) return;
      for (const { scope, icon } of icons) {
        if (!icon.ok) continue;
        const seen = JSON.stringify(icon.value ?? null);
        const previous = lastIconRef.current.get(scope);
        lastIconRef.current.set(scope, seen);
        if (fromChange && previous !== undefined && previous !== seen) onIconChangedRef.current?.(scope);
      }
      const next: ProjectRecordNames = {
        byScope: new Map(Object.entries(read.byScope)),
        byRoot: new Map(Object.entries(read.byRoot)),
      };
      setNames((current) => (sameMap(current.byScope, next.byScope) && sameMap(current.byRoot, next.byRoot) ? current : next));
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
