import React, { memo, useCallback, useEffect, useState, useSyncExternalStore, type SetStateAction } from "react";
import { ArrowRight } from "@phosphor-icons/react";
import type { SearchResultItem } from "../../../shared/types/search";
import { cn } from "../ui/cn";
import { CommandPaletteGlyph, paletteCaption } from "./commandPaletteMarks";
import { SearchResultRow, ShowMoreRow } from "./commandPaletteSearch";
import { ThreadResultRow, type ThreadIndexEntry } from "./commandPaletteThreads";

/**
 * The palette's highlighted row, kept outside React state.
 *
 * A hover or an arrow key used to set state on the whole palette, so every
 * move re-rendered its 3,000-line tree and every visible row. Rows now
 * subscribe to "am I the highlighted one?", so a move re-renders only the row
 * that loses the highlight and the row that gains it.
 */
export type PaletteSelection = {
  get: () => number;
  /** Highlight a row and tell the rows that changed. */
  set: (next: SetStateAction<number>) => void;
  /**
   * Write without telling anyone: for resets during the palette's render
   * (opening, closing, switching mode), where the rows on screen are going
   * away and the rows that mount next read the new value.
   */
  setQuietly: (next: number) => void;
  subscribe: (listener: () => void) => () => void;
};

export function createPaletteSelection(initial = 0): PaletteSelection {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (next) => {
      const value = typeof next === "function" ? next(current) : next;
      if (value === current) return;
      current = value;
      for (const listener of listeners) listener();
    },
    setQuietly: (next) => {
      current = next;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** One selection for the palette's whole life. */
export function usePaletteSelection(): PaletteSelection {
  const [selection] = useState(createPaletteSelection);
  return selection;
}

/** Whether row `index` is highlighted; re-renders only when that answer flips. */
export function usePaletteRowSelected(selection: PaletteSelection, index: number): boolean {
  return useSyncExternalStore(
    selection.subscribe,
    () => selection.get() === index,
    () => selection.get() === index,
  );
}

/**
 * Keeps the highlighted row in view while `active`. Its own component, so a
 * highlight move re-renders this and nothing above it.
 */
export function PaletteSelectionScroller({
  selection,
  active,
  scrollTo,
}: {
  selection: PaletteSelection;
  active: boolean;
  scrollTo: (index: number) => void;
}) {
  const index = useSyncExternalStore(selection.subscribe, selection.get, selection.get);
  useEffect(() => {
    if (active) scrollTo(index);
  }, [active, index, scrollTo]);
  return null;
}

export type PaletteCommand = {
  id: string;
  title: string;
  hint?: string;
  shortcut?: string;
};

function PaletteCommandRowImpl<C extends PaletteCommand>({
  command,
  index,
  selection,
  onRun,
}: {
  command: C;
  index: number;
  selection: PaletteSelection;
  onRun: (command: C) => void;
}) {
  const isSelected = usePaletteRowSelected(selection, index);
  return (
    <li>
      <button
        type="button"
        data-cmd-item
        className={cn(
          "mx-2 flex w-[calc(100%-1rem)] items-center gap-3 rounded-lg border border-transparent px-2.5 py-2 text-left transition-colors",
          isSelected ? "bg-fg/[0.06]" : "hover:bg-fg/[0.04]",
        )}
        onMouseEnter={() => selection.set(index)}
        onClick={() => onRun(command)}
      >
        <CommandPaletteGlyph id={command.id} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium text-[var(--color-fg)]">
            {command.title}
          </div>
          {command.hint ? (
            <div className="mt-0.5 truncate text-xs text-[var(--color-muted-fg)]">
              {paletteCaption(command.hint)}
            </div>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          {command.shortcut ? (
            <span className="hidden rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-2 py-1 text-[10px] font-mono text-[var(--color-muted-fg)] sm:inline-flex">
              {command.shortcut}
            </span>
          ) : null}
          <ArrowRight size={14} weight="regular" className="text-[var(--color-muted-fg)]" />
        </div>
      </button>
    </li>
  );
}

export const PaletteCommandRow = memo(PaletteCommandRowImpl) as typeof PaletteCommandRowImpl;

type SearchResultRowProps = React.ComponentProps<typeof SearchResultRow>;

export const PaletteSearchResultRow = memo(function PaletteSearchResultRow({
  selection,
  ...props
}: Omit<SearchResultRowProps, "isSelected" | "onHover"> & { selection: PaletteSelection }) {
  const isSelected = usePaletteRowSelected(selection, props.index);
  return <SearchResultRow {...props} isSelected={isSelected} onHover={selection.set} />;
});

type ThreadResultRowProps = React.ComponentProps<typeof ThreadResultRow>;

export const PaletteThreadResultRow = memo(function PaletteThreadResultRow({
  selection,
  contentHit,
  onActivateThread,
  ...props
}: Omit<ThreadResultRowProps, "isSelected" | "onHover" | "onActivate" | "contentHit"> & {
  selection: PaletteSelection;
  contentHit: SearchResultItem | null;
  /** Opens the thread; a content hit opens it at the matching message. */
  onActivateThread: (entry: ThreadIndexEntry, contentHit: SearchResultItem | null) => void;
}) {
  const isSelected = usePaletteRowSelected(selection, props.index);
  const onActivate = useCallback(
    (entry: ThreadIndexEntry) => onActivateThread(entry, contentHit),
    [contentHit, onActivateThread],
  );
  return (
    <ThreadResultRow
      {...props}
      contentHit={contentHit}
      isSelected={isSelected}
      onHover={selection.set}
      onActivate={onActivate}
    />
  );
});

type ShowMoreRowProps = React.ComponentProps<typeof ShowMoreRow>;

export const PaletteShowMoreRow = memo(function PaletteShowMoreRow({
  selection,
  ...props
}: Omit<ShowMoreRowProps, "isSelected" | "onHover"> & { selection: PaletteSelection }) {
  const isSelected = usePaletteRowSelected(selection, props.index);
  return <ShowMoreRow {...props} isSelected={isSelected} onHover={selection.set} />;
});
