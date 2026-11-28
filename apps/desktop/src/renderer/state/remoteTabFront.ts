import { shallow } from "zustand/shallow";
import type { OpenProjectBinding } from "../../shared/types";

type RemoteOpenProjectBinding = Extract<OpenProjectBinding, { kind: "remote" }>;

/**
 * One object per unchanged binding. Main and preload push a tab's binding
 * again on every open and reconnect, as a new object with the same fields; a
 * new object re-renders, and re-runs every effect keyed on, everything that
 * reads it. Returns the first of `known` with the same key and fields as
 * `incoming`, else `incoming`. Every store path that writes a binding or a tab
 * entry goes through this, so `App` can key a tab's surface on identity alone.
 */
export function reuseTabBinding<T extends OpenProjectBinding>(
  known: ReadonlyArray<OpenProjectBinding | null | undefined>,
  incoming: T,
): T {
  for (const candidate of known) {
    if (candidate && candidate.key === incoming.key && shallow(candidate, incoming)) return candidate as T;
  }
  return incoming;
}

/** `reuseTabBinding` for a whole tab list: the previous list itself when no entry changed. */
export function reuseTabBindings(
  previous: RemoteOpenProjectBinding[],
  next: RemoteOpenProjectBinding[],
): RemoteOpenProjectBinding[] {
  if (previous === next) return previous;
  const reused = next.map((entry) => reuseTabBinding(previous, entry));
  return reused.length === previous.length && reused.every((entry, index) => entry === previous[index])
    ? previous
    : reused;
}

/**
 * The tab list with `binding` as its tab's entry; the list itself when that
 * entry is already this object. A tab not in the list is added, unless
 * `append` is false (an open that lands after its tab was closed).
 */
export function withTabEntry(
  tabs: RemoteOpenProjectBinding[],
  binding: RemoteOpenProjectBinding,
  options: { append?: boolean } = {},
): RemoteOpenProjectBinding[] {
  const index = tabs.findIndex((entry) => entry.key === binding.key);
  if (index === -1) return options.append === false ? tabs : [...tabs, binding];
  if (tabs[index] === binding) return tabs;
  return tabs.map((entry, entryIndex) => (entryIndex === index ? binding : entry));
}
