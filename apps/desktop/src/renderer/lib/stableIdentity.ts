import {
  createElement,
  memo,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type FunctionComponent,
  type SetStateAction,
} from "react";

/** Compare maps by key/value identity so derived values can retain identity across renders. */
export function sameMapContents<K, V>(previous: ReadonlyMap<K, V>, next: ReadonlyMap<K, V>): boolean {
  if (previous === next) return true;
  if (previous.size !== next.size) return false;
  for (const [key, value] of next) {
    if (!previous.has(key) || previous.get(key) !== value) return false;
  }
  return true;
}

/** Compare set contents so derived values can retain identity across renders. */
export function sameSetContents<T>(previous: ReadonlySet<T>, next: ReadonlySet<T>): boolean {
  if (previous === next) return true;
  if (previous.size !== next.size) return false;
  for (const value of next) if (!previous.has(value)) return false;
  return true;
}

/** Compare ordered key lists used by virtualized transcript rows. */
export function sameKeyList(previous: readonly string[], next: readonly string[]): boolean {
  if (previous === next) return true;
  if (previous.length !== next.length) return false;
  for (let index = 0; index < previous.length; index += 1) {
    if (previous[index] !== next[index]) return false;
  }
  return true;
}

/**
 * Deep structural equality for plain JSON-like values returned over IPC
 * without allocating serialized JSON strings. Matches `JSON.stringify`
 * semantics for omitted vs `undefined` object keys while remaining order-agnostic.
 */
export function isStructurallyEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!isStructurallyEqual(left[index], right[index])) return false;
    }
    return true;
  }
  if (left instanceof Date || right instanceof Date) {
    return left instanceof Date && right instanceof Date && Object.is(left.getTime(), right.getTime());
  }
  if (Object.getPrototypeOf(left) !== Object.getPrototypeOf(right)) return false;
  const leftObj = left as Record<string, unknown>;
  const rightObj = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftObj);
  const rightKeys = Object.keys(rightObj);
  let leftDefined = 0;
  for (let index = 0; index < leftKeys.length; index += 1) {
    const key = leftKeys[index]!;
    const leftVal = leftObj[key];
    if (leftVal === undefined) continue;
    leftDefined += 1;
    if (!Object.prototype.hasOwnProperty.call(rightObj, key)) return false;
    if (!isStructurallyEqual(leftVal, rightObj[key])) return false;
  }
  let rightDefined = 0;
  for (let index = 0; index < rightKeys.length; index += 1) {
    if (rightObj[rightKeys[index]!] !== undefined) rightDefined += 1;
  }
  return leftDefined === rightDefined;
}

/** `current` when `incoming` is structurally identical, else `incoming`. */
export function reuseStructurallyEqualValue<T>(incoming: T, current: T): T {
  return isStructurallyEqual(incoming, current) ? current : incoming;
}

/**
 * `current` when `incoming` holds the same values in the same order (compared
 * structurally), else `incoming`. For lists re-read over IPC, where a fresh
 * read is never reference-equal to the last one.
 */
export function reuseStructurallyEqualArray<T>(incoming: T[], current: T[] | undefined): T[];
export function reuseStructurallyEqualArray<T>(incoming: T[] | undefined, current: T[] | undefined): T[] | undefined;
export function reuseStructurallyEqualArray<T>(
  incoming: T[] | undefined,
  current: T[] | undefined,
): T[] | undefined {
  if (!incoming || !current || incoming.length !== current.length) return incoming;
  for (let index = 0; index < incoming.length; index += 1) {
    if (!isStructurallyEqual(incoming[index], current[index])) return incoming;
  }
  return current;
}

/**
 * A re-read list with the previous object kept for every row whose contents
 * did not change (matched by id), and the previous array itself when nothing
 * changed. Rows passed to memoized children then keep their identity.
 */
export function reconcileRowsById<T extends { id: string }>(previous: T[], next: T[]): T[] {
  return reconcileRowsByKey(previous, next, (row) => row.id);
}

/** `reconcileRowsById` for rows whose key is not an `id` field. */
export function reconcileRowsByKey<T>(previous: T[], next: T[], keyOf: (row: T) => string): T[] {
  if (previous === next) return previous;
  const previousById = new Map(previous.map((row) => [keyOf(row), row]));
  let changed = previous.length !== next.length;
  const merged = next.map((row, index) => {
    const prior = previousById.get(keyOf(row));
    const kept = prior && (prior === row || JSON.stringify(prior) === JSON.stringify(row)) ? prior : row;
    if (!changed && previous[index] !== kept) changed = true;
    return kept;
  });
  return changed ? merged : previous;
}

/** Retain a derived value's identity while its relevant contents are unchanged. */
export function useStableIdentity<T>(next: T, isSame: (previous: T, next: T) => boolean): T {
  const ref = useRef(next);
  if (ref.current !== next && !isSame(ref.current, next)) {
    ref.current = next;
  }
  return ref.current;
}

/**
 * A stable function that always calls the latest `fn`, or `undefined` while
 * `fn` is. For handlers passed into memoized subtrees: a parent that rebuilds
 * its closures on every render would otherwise re-render every memoized child
 * that receives them. Identity changes only when the handler appears or goes.
 */
export function useLatestCallback<F extends (...args: never[]) => unknown>(fn: F): F;
export function useLatestCallback<F extends (...args: never[]) => unknown>(fn: F | undefined): F | undefined;
export function useLatestCallback<F extends (...args: never[]) => unknown>(fn: F | undefined): F | undefined {
  const latest = useRef(fn);
  latest.current = fn;
  const stable = useRef<F | null>(null);
  stable.current ??= ((...args: Parameters<F>) => (latest.current as F)(...args)) as F;
  return fn ? stable.current : undefined;
}

/**
 * `memo(Component)` whose function props are stable proxies to the latest
 * handler. For a memoized component its parent renders with fresh inline
 * callbacks (a list row, a card): plain `memo` would never skip it. The thin
 * wrapper renders every time and refreshes the handlers; the component itself
 * renders only when a non-function prop changes. A handler that is absent
 * stays absent, so controls gated on its presence behave as before. Plain
 * callbacks only: a component type or render prop must not go through here.
 *
 * `options.keepIdentityFor` names handlers whose *identity* is itself an input:
 * an effect keyed on one re-runs when it changes (the composer's attachment
 * search refetches when the search source changes). A proxy would freeze that
 * signal, so those pass through untouched — and the component then re-renders
 * whenever they change, exactly as it did before the memo.
 */
export function memoWithLatestHandlers<P extends object>(
  Component: ComponentType<P>,
  options?: { keepIdentityFor?: readonly string[] },
): FunctionComponent<P> {
  const keepIdentity = new Set(options?.keepIdentityFor ?? []);
  const Inner = memo(Component) as unknown as ComponentType<P>;
  function WithLatestHandlers(props: P) {
    const latest = useRef(props);
    latest.current = props;
    const proxies = useRef(new Map<string, (...args: unknown[]) => unknown>());
    const forwarded: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
      if (typeof value !== "function" || keepIdentity.has(key)) {
        forwarded[key] = value;
        continue;
      }
      let proxy = proxies.current.get(key);
      if (!proxy) {
        proxy = (...args: unknown[]) => (latest.current as Record<string, (...a: unknown[]) => unknown>)[key]!(...args);
        proxies.current.set(key, proxy);
      }
      forwarded[key] = proxy;
    }
    return createElement(Inner, forwarded as P);
  }
  WithLatestHandlers.displayName = `WithLatestHandlers(${Component.displayName ?? Component.name ?? "Component"})`;
  return WithLatestHandlers;
}

/**
 * A render-time value kept until one of its inputs changes, for code below an
 * early return where `useMemo` cannot go. The map comes from a `useRef` above
 * the return. Like `useMemo`, every value the builder reads belongs in `deps`.
 */
export type RenderCache = Map<string, { deps: readonly unknown[]; value: unknown }>;

export function cachedForRender<T>(
  cache: RenderCache,
  key: string,
  deps: readonly unknown[],
  build: () => T,
): T {
  const hit = cache.get(key);
  if (hit && hit.deps.length === deps.length && hit.deps.every((dep, index) => Object.is(dep, deps[index]))) {
    return hit.value as T;
  }
  const value = build();
  cache.set(key, { deps, value });
  return value;
}

/**
 * `useState` whose setter drops a plain value equal to the one most recently
 * asked for. React cannot drop a same-value write early while the component
 * has other updates queued, so each such write renders the component again.
 * A functional update always goes through.
 */
export function useStateSkippingSameValue<T>(initial: T): [T, (next: SetStateAction<T>) => void] {
  const [value, setValue] = useState(initial);
  // The value most recently asked for; `pending` while a functional update is queued.
  const requested = useRef<{ pending: true } | { pending: false; value: T }>({ pending: false, value });
  const set = useCallback((next: SetStateAction<T>) => {
    if (typeof next === "function") {
      requested.current = { pending: true };
    } else {
      if (!requested.current.pending && Object.is(requested.current.value, next)) return;
      requested.current = { pending: false, value: next };
    }
    setValue(next);
  }, []);
  // Every commit: a functional update that kept the value must still clear the mark.
  useLayoutEffect(() => {
    requested.current = { pending: false, value };
  });
  return [value, set];
}

/**
 * Functional updates for "clear it": the current value when it is already
 * empty, so a reset that finds nothing to clear (every chat switch runs several)
 * does not re-render the pane with an equal new array or record.
 */
export function keepEmptyArray<T>(previous: T[]): T[] {
  return previous.length === 0 ? previous : [];
}

export function keepEmptyRecord<V>(previous: Record<string, V>): Record<string, V> {
  return Object.keys(previous).length === 0 ? previous : {};
}

export function keepEmptySet<T>(previous: Set<T>): Set<T> {
  return previous.size === 0 ? previous : new Set();
}

/** Like keepEmptyArray, for a restored value: `next`, unless both it and the current value are empty. */
export function orKeepEmptyArray<T>(next: T[]): (previous: T[]) => T[] {
  return (previous) => (next.length === 0 && previous.length === 0 ? previous : next);
}

export function orKeepEmptyRecord<V>(next: Record<string, V>): (previous: Record<string, V>) => Record<string, V> {
  return (previous) => (Object.keys(next).length === 0 && Object.keys(previous).length === 0 ? previous : next);
}
