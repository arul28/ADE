/**
 * Where a project setting of this computer also applies. The setting itself
 * stays with this computer's copy of the project; a ticked computer holds the
 * same value in its own account row, which its brain reads before its file.
 * Nothing is sent anywhere until the person ticks a computer.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ACCOUNT_SCOPE_ALL, accountDeviceSettingKey } from "../../../../shared/accountSettingsScope";
import { settingPlaces } from "../../../../shared/settingPlaces";
import type { OpenProjectBinding } from "../../../../shared/types";
import { BRAND } from "../../../../shared/brand";
import { isAdeAvailable } from "../../../lib/adeAvailability";
import { useActiveRepositoryTab } from "../../../state/repositoryScope";
import { useWhereComputers, type WhereComputer } from "./WhereButton";

const NO_SCOPES: readonly string[] = [];

type Rows = ReadonlyMap<string, unknown>;

const rowId = (scope: string, key: string): string => `${scope}\n${key}`;

/** The same text for the same value, whatever the order of its fields. */
const textOf = (value: unknown): string => JSON.stringify(value, (_key, part: unknown) =>
  part && typeof part === "object" && !Array.isArray(part)
    ? Object.fromEntries(Object.entries(part).sort(([a], [b]) => a.localeCompare(b)))
    : part);

export type PlacedSetting<T> = {
  /** Every computer it can apply to, this one first. */
  computers: readonly WhereComputer[];
  thisComputerId: string;
  /** The computers with this computer's value, this one included. */
  on: readonly string[];
  /** The other ticked computers. */
  others: readonly WhereComputer[];
  projectName: string;
  /** This computer's value sits in the account, not in the project's file. */
  hasRowHere: boolean;
  /** It applies to every project on the ticked computers. */
  allProjects: boolean;
  /** Give `value` to one more computer, or let that computer use its own again. */
  toggle(id: string, on: boolean, value: T): Promise<void>;
  /** This computer's value changed: bring the named computers along. */
  follow(value: T, computerIds: readonly string[]): Promise<void>;
  setAllProjects(all: boolean, value: T): Promise<void>;
};

export function usePlacedSetting<T>({
  setting,
  value,
  pin,
  parse,
  acrossProjects = false,
}: {
  /** The account row's key. */
  setting: string;
  /** What this computer's copy uses now; undefined until it is read. */
  value: T | undefined;
  /** This computer's copy of the project. Null when the page shows another computer's. */
  pin: OpenProjectBinding | null;
  /** A row's value, or undefined for one the brain ignores. Keep it stable. */
  parse: (row: unknown) => T | undefined;
  /** It can also apply to every project. Without it, only this project's rows are ever written. */
  acrossProjects?: boolean;
}): PlacedSetting<T> | null {
  const { computers: everyComputer, thisComputerId } = useWhereComputers();
  const tab = useActiveRepositoryTab();
  // The repository's addresses, its current one first: that one takes the
  // writes. A project with no remote has none, and no choice here.
  const repoScopes = tab?.kind === "account" ? tab.repoKeys : NO_SCOPES;
  const ready = pin !== null && repoScopes.length > 0 && thisComputerId !== null && isAdeAvailable(window.ade?.accountSettings?.remove);

  const [rows, setRows] = useState<Rows | null>(null);
  // The value the ticks are compared with. It moves together with the rows a
  // change writes, so a tick never blinks while a change is being saved.
  const [baseline, setBaseline] = useState<string | undefined>(undefined);
  const valueText = value === undefined ? undefined : textOf(value);
  useEffect(() => setBaseline(valueText), [valueText]);

  const writing = useRef(0);
  const request = useRef(0);
  const load = useCallback(async () => {
    const api = window.ade.accountSettings;
    if (!api) return;
    const mine = ++request.current;
    const answers = await Promise.all([...repoScopes, ACCOUNT_SCOPE_ALL].map((each) => api.list({ scope: each }).catch(() => null)));
    if (mine !== request.current || writing.current > 0) return;
    const next = new Map<string, unknown>();
    for (const answer of answers) {
      if (!answer?.ok) return setRows(null);
      for (const row of answer.value) {
        if (row.key === setting || row.key.endsWith(`.${setting}`)) next.set(rowId(row.scope, row.key), row.value);
      }
    }
    setRows(next);
  }, [repoScopes, setting]);

  useEffect(() => {
    setRows(null);
    if (!ready) return undefined;
    void load();
    const stop = window.ade.accountSettings?.onChanged?.(() => void load());
    return () => {
      request.current += 1;
      stop?.();
    };
  }, [load, ready]);

  /** Run account writes in order, then read the rows again. A refused write throws. */
  const write = useCallback(async (steps: ReadonlyArray<{ scope: string; key: string; value?: unknown }>, settled?: T) => {
    const api = window.ade.accountSettings;
    if (!api?.remove) return;
    writing.current += 1;
    try {
      for (const step of steps) {
        const result = step.value === undefined
          ? await api.remove({ scope: step.scope, key: step.key })
          : await api.set({ scope: step.scope, key: step.key, value: step.value });
        if (!result.ok) throw new Error(`${BRAND.NAME} couldn't reach your account settings. Try again in a moment.`);
      }
      if (settled !== undefined) setBaseline(textOf(settled));
    } finally {
      writing.current -= 1;
      await load();
    }
  }, [load]);

  const placeOf = useCallback((id: string): { scope: string; value: T } | null => {
    if (!rows) return null;
    for (const place of settingPlaces(setting, { repoScopes, deviceId: id })) {
      const held = parse(rows.get(rowId(place.scope, place.key)));
      if (held !== undefined) return { scope: place.scope, value: held };
    }
    return null;
  }, [parse, repoScopes, rows, setting]);

  return useMemo(() => {
    if (!ready || !rows || baseline === undefined || !thisComputerId) return null;
    const computers = everyComputer.filter((computer) => !computer.cloud && accountDeviceSettingKey(computer.id, setting) !== null);
    const others = computers.filter((computer) => {
      if (computer.id === thisComputerId) return false;
      const place = placeOf(computer.id);
      return place !== null && textOf(place.value) === baseline;
    });
    const placeHere = placeOf(thisComputerId);
    const allProjects = acrossProjects && placeHere?.scope === ACCOUNT_SCOPE_ALL;
    const keyOf = (id: string): string => accountDeviceSettingKey(id, setting)!;
    const heldIn = (id: string) => (acrossProjects ? [...repoScopes, ACCOUNT_SCOPE_ALL] : repoScopes).filter((scope) => rows.has(rowId(scope, keyOf(id))));
    /** The row goes in one scope; any other scope's is dropped, so it can't win. */
    const place = (id: string, all: boolean, next: T) => {
      const scope = all ? ACCOUNT_SCOPE_ALL : repoScopes[0]!;
      return [
        { scope, key: keyOf(id), value: next },
        ...heldIn(id).filter((each) => each !== scope).map((each) => ({ scope: each, key: keyOf(id) })),
      ];
    };
    return {
      computers,
      thisComputerId,
      on: [thisComputerId, ...others.map((computer) => computer.id)],
      others,
      projectName: tab?.displayName ?? "this project",
      hasRowHere: placeHere !== null,
      allProjects,
      toggle: (id, on, next) => write(on
        ? place(id, allProjects, next)
        : heldIn(id).map((scope) => ({ scope, key: keyOf(id) }))),
      follow: (next, ids) => write(ids.flatMap((id) => place(id, allProjects, next)), next),
      setAllProjects: (all, next) => write([thisComputerId, ...others.map((computer) => computer.id)].flatMap((id) => place(id, all, next))),
    };
  }, [acrossProjects, baseline, everyComputer, placeOf, ready, repoScopes, rows, setting, tab?.displayName, thisComputerId, write]);
}
