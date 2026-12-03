import { create } from "zustand";
import type { CSSProperties } from "react";
import { captureHomeWidgetAdded } from "./homeAnalytics";
import { markFoundHere } from "../../onboarding/foundFeatures";

/**
 * The home page's widget layout: which widgets, in what order, at what size,
 * plus the page's card look. Per computer, like Appearance: it describes one
 * screen, so it lives in this machine's localStorage (the same durable store
 * the app's other screen-shaped preferences use) and never syncs.
 *
 * The default preset is the stack the page ships with: Pull requests with
 * Contributions under it, Projects with Working now under it, and the clock
 * and weather beside them.
 *
 * Saved layouts: the page keeps named presets ("Default" first) and shows the
 * active one; every edit lands in the active preset. Version 2 storage holds
 * the presets; the active one is mirrored to version 1
 * (`ade.home.layout.v1`), which older builds read and this one falls back to
 * when version 2 is missing or unusable.
 *
 * A new shipped stack reaches everybody once: `defaultStack` records the
 * version this store has seen, and an older one (or none) puts the new stack
 * in as "Default" on the next launch and shows it. Presets the user saved
 * themselves stay in the switcher, and everything is editable again from
 * there.
 */

/** Version 1: one layout. Kept in step with the active preset so an older build keeps opening the page the user last saw. */
export const HOME_LAYOUT_STORAGE_KEY = "ade.home.layout.v1";
/** Version 2: named presets and which one is showing. */
export const HOME_LAYOUTS_STORAGE_KEY = "ade.home.layouts.v2";

/**
 * The shipped default stack's version. Bump it when `defaultHomeLayout`
 * changes in a way every user should see: the next launch puts the new stack
 * in as "Default" and shows it, once (see the file header).
 */
export const HOME_DEFAULT_STACK_VERSION = 2;

/** Cycles saved layouts while the home page shows; rebindable in keybindings. */
export const HOME_LAYOUT_KEYBINDING = { id: "home.layout.next", fallback: "Mod+Shift+L" } as const;

export type HomeWidgetType =
  | "projects"
  | "running"
  | "activity"
  | "limits"
  | "prs"
  | "clock"
  | "pomodoro"
  | "clipboard"
  | "machine"
  | "heatmap"
  | "shipped"
  | "feed"
  | "nowPlaying"
  | "tips"
  | "projectIssues"
  | "projectAttention"
  | "projectActive"
  | "projectCopies"
  | "projectCto";

/**
 * The stored size: S is Compact, M and W are Regular (stored as the shape the
 * widget's Regular class has, tall or wide, which is what older builds read),
 * L is Large. The layout engine reads it as a size class (`homeGridPack.ts`).
 */
export type HomeWidgetSize = "s" | "m" | "l" | "w";

export const HOME_WIDGET_SIZES: readonly HomeWidgetSize[] = ["s", "m", "l", "w"];

export type HomeLayoutItem = {
  id: string;
  type: HomeWidgetType;
  /** Its size class (see HomeWidgetSize). */
  size: HomeWidgetSize;
  /** Shares the previous widget's cell, below it (Working now under Projects). */
  stacked?: boolean;
  /** Half a column narrower than its class, giving the room to its neighbours (`homeGridPack.ts`). */
  narrow?: boolean;
  /** Widget-owned options (a weather place, a timer length). */
  settings?: Record<string, unknown>;
};

export type HomeAppearance = {
  /** Card fill strength, 0–100 (% of the theme background). Null follows the theme. */
  cardOpacity: number | null;
  /** Backdrop blur in px, 0–40. Null follows the theme (none on a gradient, 20 over a picture). */
  cardBlur: number | null;
};

export function homeCardAppearanceStyle({ cardOpacity, cardBlur }: HomeAppearance): CSSProperties | undefined {
  if (cardOpacity == null && cardBlur == null) return undefined;
  return {
    ...(cardOpacity == null ? {} : { "--kit-card-bg": `color-mix(in srgb, var(--color-bg) ${cardOpacity}%, transparent)` }),
    ...(cardBlur == null ? {} : { "--kit-card-blur": cardBlur > 0 ? `blur(${cardBlur}px) saturate(1.25)` : "none" }),
  } as CSSProperties;
}

/** The app buttons beside the hero actions; each can be taken off the page and put back. */
export type HomeApp = "appleMusic" | "spotify";

export const HOME_APPS: readonly HomeApp[] = ["appleMusic", "spotify"];

export type HomeLayout = {
  items: HomeLayoutItem[];
  columns: 3 | 4;
  appearance: HomeAppearance;
  /** App buttons taken off this layout. Both show by default. */
  hiddenApps: HomeApp[];
};

const WIDGET_TYPES = new Set<HomeWidgetType>([
  "projects", "running", "activity", "limits", "prs", "clock", "pomodoro", "clipboard", "machine", "heatmap", "shipped", "feed", "nowPlaying", "tips",
]);

export function defaultHomeLayout(): HomeLayout {
  return {
    items: [
      { id: "projects", type: "projects", size: "m" },
      { id: "running", type: "running", size: "s", stacked: true },
      { id: "prs", type: "prs", size: "s" },
      { id: "heatmap", type: "heatmap", size: "w" },
      { id: "clock", type: "clock", size: "s" },
    ],
    columns: 3,
    appearance: { cardOpacity: null, cardBlur: null },
    hiddenApps: [],
  };
}

function clampOrNull(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.round(Math.min(max, Math.max(min, value)));
}

export function normalizeHomeLayout(value: unknown): HomeLayout {
  const fallback = defaultHomeLayout();
  if (!value || typeof value !== "object") return fallback;
  const raw = value as Record<string, unknown>;
  const seen = new Set<string>();
  const items: HomeLayoutItem[] = [];
  for (const entry of Array.isArray(raw.items) ? raw.items : []) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const type = item.type as HomeWidgetType;
    const id = typeof item.id === "string" && item.id ? item.id.slice(0, 64) : null;
    if (!id || !WIDGET_TYPES.has(type) || seen.has(id)) continue;
    seen.add(id);
    let size = HOME_WIDGET_SIZES.includes(item.size as HomeWidgetSize) ? (item.size as HomeWidgetSize) : "s";
    // A build with free resizing stored cells; they read as the class of that area.
    const cells = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 6 ? value : null);
    const w = cells(item.w);
    const h = cells(item.h);
    if (w != null && h != null) size = w * h <= 1 ? "s" : w * h >= 4 ? "l" : w >= 2 ? "w" : "m";
    items.push({
      id,
      type,
      size,
      ...(item.stacked === true && items.length > 0 ? { stacked: true } : {}),
      ...(item.narrow === true ? { narrow: true } : {}),
      ...(item.settings && typeof item.settings === "object" ? { settings: item.settings as Record<string, unknown> } : {}),
    });
  }
  const appearance = (raw.appearance && typeof raw.appearance === "object" ? raw.appearance : {}) as Record<string, unknown>;
  return {
    items: Array.isArray(raw.items) ? items : fallback.items,
    columns: raw.columns === 4 ? 4 : 3,
    appearance: {
      cardOpacity: clampOrNull(appearance.cardOpacity, 0, 100),
      cardBlur: clampOrNull(appearance.cardBlur, 0, 40),
    },
    hiddenApps: HOME_APPS.filter((app) => Array.isArray(raw.hiddenApps) && raw.hiddenApps.includes(app)),
  };
}

export type HomeLayoutPreset = { id: string; name: string; layout: HomeLayout };

export type HomeLayouts = {
  version: 2;
  /** The shipped default stack this store has already taken (see HOME_DEFAULT_STACK_VERSION). */
  defaultStack: number;
  activeId: string;
  presets: HomeLayoutPreset[];
};

export const DEFAULT_PRESET_ID = "default";
const PRESET_NAME_MAX = 40;
/**
 * Saved layouts the page lets the user keep; "Save as…" is off at the limit.
 * A stored store holds one more than that: the shipped "Default" preset, so
 * putting it in never drops a layout the user saved.
 */
export const HOME_LAYOUT_PRESETS_MAX = 12;
/** What a stored store may hold: the user's layouts, plus the shipped "Default". */
export const HOME_LAYOUT_PRESETS_STORED_MAX = HOME_LAYOUT_PRESETS_MAX + 1;

function defaultLayouts(): HomeLayouts {
  return {
    version: 2,
    defaultStack: HOME_DEFAULT_STACK_VERSION,
    activeId: DEFAULT_PRESET_ID,
    presets: [{ id: DEFAULT_PRESET_ID, name: "Default", layout: defaultHomeLayout() }],
  };
}

/**
 * The shipped stack takes over the "Default" preset and shows, once per
 * version. Everything the user saved themselves (other presets) stays where it
 * was, in the switcher, and none of it is dropped for lack of room:
 * `HOME_LAYOUT_PRESETS_STORED_MAX` reserves the shipped preset's slot: the read
 * bound counts it, and every store this build writes has the "Default" among
 * its presets.
 */
function withShippedDefaultStack(layouts: HomeLayouts): HomeLayouts {
  const others = layouts.presets.filter((preset) => preset.id !== DEFAULT_PRESET_ID);
  const shipped: HomeLayoutPreset = { id: DEFAULT_PRESET_ID, name: uniqueName("Default", others), layout: defaultHomeLayout() };
  return { version: 2, defaultStack: HOME_DEFAULT_STACK_VERSION, activeId: DEFAULT_PRESET_ID, presets: [shipped, ...others] };
}

/** The layouts the user saved themselves: every preset but the shipped "Default" one. */
export function savedPresetCount(presets: readonly HomeLayoutPreset[]): number {
  return presets.filter((preset) => preset.id !== DEFAULT_PRESET_ID).length;
}

export function cleanPresetName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/\s+/g, " ").trim().slice(0, PRESET_NAME_MAX);
  return name || null;
}

/** The shipped stack a stored layout has already taken: its marker, or 0 when it has none or cannot be read. */
function storedDefaultStack(stored: unknown): number {
  const marker = stored && typeof stored === "object" ? (stored as { defaultStack?: unknown }).defaultStack : null;
  return typeof marker === "number" && Number.isFinite(marker) ? Math.max(0, Math.floor(marker)) : 0;
}

/**
 * Reads stored layouts: version 2 when present and usable, else the version 1
 * layout beside the shipped default, else the shipped default. Bad entries are
 * dropped one by one; there is always at least one preset and the active id
 * always names one of them.
 *
 * A store that has not seen the current shipped stack (a `defaultStack` below
 * HOME_DEFAULT_STACK_VERSION, or none at all) comes back showing it; the
 * caller persists that, so it happens once. A store from before the presets
 * (version 1) gets it too — the stack everyone opens the page to is the point
 * — with the layout it held kept as a preset of its own, so opening on the new
 * stack costs nobody their arrangement.
 */
export function normalizeHomeLayouts(stored: unknown, legacy?: unknown): HomeLayouts {
  if (stored && typeof stored === "object" && Array.isArray((stored as { presets?: unknown }).presets)) {
    const raw = stored as { activeId?: unknown; presets: unknown[] };
    const seen = new Set<string>();
    const presets: HomeLayoutPreset[] = [];
    for (const entry of raw.presets) {
      if (!entry || typeof entry !== "object" || presets.length >= HOME_LAYOUT_PRESETS_STORED_MAX) continue;
      const preset = entry as Record<string, unknown>;
      const id = typeof preset.id === "string" && preset.id ? preset.id.slice(0, 64) : null;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      presets.push({ id, name: cleanPresetName(preset.name) ?? "Untitled", layout: normalizeHomeLayout(preset.layout) });
    }
    if (presets.length > 0) {
      const activeId = typeof raw.activeId === "string" && seen.has(raw.activeId) ? raw.activeId : presets[0]!.id;
      const stack = storedDefaultStack(stored);
      const layouts: HomeLayouts = { version: 2, defaultStack: Math.max(1, stack), activeId, presets };
      return stack >= HOME_DEFAULT_STACK_VERSION ? layouts : withShippedDefaultStack(layouts);
    }
  }
  // Nothing usable in version 2. The version 1 layout is this computer's own
  // arrangement: it becomes a preset, and the shipped stack opens the page.
  if (legacy != null) {
    return withShippedDefaultStack({
      version: 2,
      defaultStack: 1,
      activeId: DEFAULT_PRESET_ID,
      presets: [{ id: "previous", name: "Previous layout", layout: normalizeHomeLayout(legacy) }],
    });
  }
  return defaultLayouts();
}

function parseStored(key: string): unknown {
  const raw = window.localStorage.getItem(key);
  return raw ? JSON.parse(raw) : null;
}

function readStoredLayouts(): HomeLayouts {
  let stored: unknown = null;
  let legacy: unknown = null;
  try {
    stored = parseStored(HOME_LAYOUTS_STORAGE_KEY);
  } catch {
    // Unreadable version 2: the version 1 layout below.
  }
  try {
    legacy = parseStored(HOME_LAYOUT_STORAGE_KEY);
  } catch {
    // Unreadable too: the shipped default.
  }
  const layouts = normalizeHomeLayouts(stored, legacy);
  // The shipped stack landed here: write it down now, so the migration runs
  // once and an edit made this session is not undone by the next launch.
  if (storedDefaultStack(stored) < HOME_DEFAULT_STACK_VERSION) writeStoredLayouts(layouts);
  return layouts;
}

function writeStoredLayouts(layouts: HomeLayouts) {
  try {
    window.localStorage.setItem(HOME_LAYOUTS_STORAGE_KEY, JSON.stringify(layouts));
    const active = layouts.presets.find((preset) => preset.id === layouts.activeId);
    if (active) window.localStorage.setItem(HOME_LAYOUT_STORAGE_KEY, JSON.stringify(active.layout));
  } catch {
    // localStorage can be full or unavailable; the layout still works this session.
  }
}

function activeLayout(layouts: HomeLayouts): HomeLayout {
  return (layouts.presets.find((preset) => preset.id === layouts.activeId) ?? layouts.presets[0]!).layout;
}

/** A cell: one widget, plus whatever is stacked under it. */
export type HomeLayoutCell = { host: HomeLayoutItem; stacked: HomeLayoutItem[] };

export function layoutCells(items: readonly HomeLayoutItem[]): HomeLayoutCell[] {
  const cells: HomeLayoutCell[] = [];
  for (const item of items) {
    const last = cells.at(-1);
    if (item.stacked && last) last.stacked.push(item);
    else cells.push({ host: item, stacked: [] });
  }
  return cells;
}

function flatten(cells: readonly HomeLayoutCell[]): HomeLayoutItem[] {
  const out: HomeLayoutItem[] = [];
  for (const cell of cells) {
    const { stacked: _host, ...host } = cell.host;
    out.push(host);
    for (const item of cell.stacked) out.push({ ...item, stacked: true });
  }
  return out;
}

/**
 * Moves a whole cell (a widget and its stack) before or after another cell.
 * A widget stacked under another moves alone, into a cell of its own.
 */
export function moveCell(items: readonly HomeLayoutItem[], fromId: string, toId: string, side: "before" | "after"): HomeLayoutItem[] {
  if (fromId === toId) return [...items];
  const cells = layoutCells(items);
  let moving: HomeLayoutCell | undefined;
  const from = cells.findIndex((cell) => cell.host.id === fromId);
  if (from >= 0) {
    [moving] = cells.splice(from, 1);
  } else {
    const owner = cells.find((cell) => cell.stacked.some((item) => item.id === fromId));
    const item = owner?.stacked.find((entry) => entry.id === fromId);
    if (!owner || !item) return [...items];
    owner.stacked = owner.stacked.filter((entry) => entry.id !== fromId);
    const { stacked: _stacked, ...host } = item;
    moving = { host, stacked: [] };
  }
  const to = cells.findIndex((cell) => cell.host.id === toId);
  if (to < 0 || !moving) return [...items];
  cells.splice(side === "before" ? to : to + 1, 0, moving);
  return flatten(cells);
}

export type HomeDropTarget = { id: string; side: "before" | "after" };

/**
 * Where a dragged widget goes when it is dropped with the pointer at `spot`
 * (grid columns and rows, fractional) over the card `hovered`. The page packs
 * widgets in order, so "before the card under the pointer" can land a widget
 * somewhere else entirely (a wide card ahead of it moves on to the next row).
 * Every place in the order is tried: the one the packer puts the widget on
 * the spot wins, else the one nearest it, with the hovered card's side
 * breaking ties. Null when the widget is already where it would land.
 */
export function dropLanding(
  items: readonly HomeLayoutItem[],
  fromId: string,
  hovered: HomeDropTarget,
  spot: { x: number; y: number },
  pack: (cells: HomeLayoutCell[]) => { placed: ReadonlyArray<{ cell: HomeLayoutCell; x: number; y: number; w: number; h: number }>; hidden: readonly HomeLayoutCell[] },
): HomeDropTarget | null {
  const naive = hovered.id === fromId ? null : hovered;
  const candidates: Array<HomeDropTarget | null> = [];
  // Staying put is a candidate for a widget with its own cell; a stacked one
  // being dragged out always leaves its stack.
  if (layoutCells(items).some((cell) => cell.host.id === fromId)) candidates.push(null);
  for (const cell of layoutCells(items)) {
    if (cell.host.id === fromId) continue;
    candidates.push({ id: cell.host.id, side: "before" }, { id: cell.host.id, side: "after" });
  }
  const seen = new Set<string>();
  let best: { target: HomeDropTarget | null; score: number[] } | null = null;
  for (const target of candidates) {
    const next = target ? moveCell(items, fromId, target.id, target.side) : [...items];
    const key = next.map((item) => `${item.id}${item.stacked ? "+" : ""}`).join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    const result = pack(layoutCells(next));
    const at = result.placed.find((placement) => placement.cell.host.id === fromId);
    const dx = at ? Math.max(at.x - spot.x, 0, spot.x - (at.x + at.w)) : Number.POSITIVE_INFINITY;
    const dy = at ? Math.max(at.y - spot.y, 0, spot.y - (at.y + at.h)) : Number.POSITIVE_INFINITY;
    const isNaive = naive != null && target != null && target.id === naive.id && target.side === naive.side;
    const score = [result.hidden.length, at ? Math.hypot(dx, dy) : Number.POSITIVE_INFINITY, isNaive ? 0 : 1];
    const index = best ? score.findIndex((value, i) => value !== best!.score[i]) : -1;
    if (!best || (index >= 0 && score[index]! < best.score[index]!)) best = { target, score };
  }
  return best ? best.target : naive;
}

/** Moves a cell one step earlier or later (keyboard reorder). */
export function nudgeCell(items: readonly HomeLayoutItem[], id: string, delta: -1 | 1): HomeLayoutItem[] {
  const cells = layoutCells(items);
  const index = cells.findIndex((cell) => cell.host.id === id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= cells.length) return [...items];
  const [moving] = cells.splice(index, 1);
  cells.splice(target, 0, moving!);
  return flatten(cells);
}

let idCounter = 0;
function newItemId(type: HomeWidgetType): string {
  idCounter += 1;
  return `${type}-${Date.now().toString(36)}${idCounter}`;
}

function newPresetId(): string {
  idCounter += 1;
  return `layout-${Date.now().toString(36)}${idCounter}`;
}

function uniqueName(name: string, presets: readonly HomeLayoutPreset[], exceptId?: string): string {
  const taken = new Set(presets.filter((preset) => preset.id !== exceptId).map((preset) => preset.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let n = 2; ; n += 1) {
    const candidate = `${name} ${n}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

export type HomeAddOptions = {
  replaceId?: string;
  /** Other widgets to set to a smaller size in the same commit (the gallery's "make room"). */
  shrink?: ReadonlyArray<{ id: string; size: HomeWidgetSize }>;
};

type HomeLayoutStore = {
  /** The active preset's layout: what the page shows. */
  layout: HomeLayout;
  presets: HomeLayoutPreset[];
  activeId: string;
  editing: boolean;
  setEditing: (editing: boolean) => void;
  moveCell: (fromId: string, toId: string, side: "before" | "after") => void;
  nudgeCell: (id: string, delta: -1 | 1) => void;
  resize: (id: string, size: HomeWidgetSize) => void;
  remove: (id: string) => void;
  /**
   * Adds a widget at the end, or in place of `replaceId`. `shrink` resizes
   * other widgets first (the gallery's "make room"), in the same commit.
   */
  add: (type: HomeWidgetType, size: HomeWidgetSize, options?: HomeAddOptions) => string;
  setStacked: (id: string, stacked: boolean) => void;
  /** Half a column narrower than its class, or back to full width. */
  setNarrow: (id: string, narrow: boolean) => void;
  updateSettings: (id: string, patch: Record<string, unknown>) => void;
  setAppearance: (patch: Partial<HomeAppearance>) => void;
  setColumns: (columns: 3 | 4) => void;
  /** Shows or hides one app button on this layout. */
  setAppShown: (app: HomeApp, shown: boolean) => void;
  /** Puts the active preset back to the shipped default. */
  reset: () => void;
  switchPreset: (id: string) => void;
  /** Next (or previous) preset, wrapping; returns the one now showing. */
  cyclePreset: (delta: 1 | -1) => HomeLayoutPreset | null;
  /** Saves the current layout as a new preset and shows it; null at the preset limit. */
  savePresetAs: (name: string) => HomeLayoutPreset | null;
  renamePreset: (id: string, name: string) => void;
  /** The last preset cannot be deleted. Deleting the active one shows the first left. */
  deletePreset: (id: string) => void;
};

export const useHomeLayoutStore = create<HomeLayoutStore>((set, get) => {
  const save = (presets: HomeLayoutPreset[], activeId: string) => {
    const layouts: HomeLayouts = { version: 2, defaultStack: HOME_DEFAULT_STACK_VERSION, activeId, presets };
    writeStoredLayouts(layouts);
    set({ presets, activeId, layout: activeLayout(layouts) });
  };
  const commit = (layout: HomeLayout) => {
    const { presets, activeId } = get();
    save(presets.map((preset) => (preset.id === activeId ? { ...preset, layout } : preset)), activeId);
  };
  const withItems = (items: HomeLayoutItem[]) => commit({ ...get().layout, items });
  const initial = typeof window === "undefined" ? defaultLayouts() : readStoredLayouts();
  return {
    layout: activeLayout(initial),
    presets: initial.presets,
    activeId: initial.activeId,
    editing: false,
    setEditing: (editing) => set({ editing }),
    moveCell: (fromId, toId, side) => withItems(moveCell(get().layout.items, fromId, toId, side)),
    nudgeCell: (id, delta) => withItems(nudgeCell(get().layout.items, id, delta)),
    resize: (id, size) => withItems(get().layout.items.map((item) => (item.id === id ? { ...item, size } : item))),
    remove: (id) => {
      const items = get().layout.items;
      const index = items.findIndex((item) => item.id === id);
      if (index < 0) return;
      const removed = items[index]!;
      const next = items.filter((item) => item.id !== id);
      // A host's stack outlives it: the first stacked widget takes the cell.
      if (!removed.stacked && next[index]?.stacked) {
        next[index] = { ...next[index]!, size: removed.size };
        delete next[index]!.stacked;
      }
      withItems(next);
    },
    add: (type, size, options) => {
      const id = newItemId(type);
      const added: HomeLayoutItem = { id, type, size };
      let items = get().layout.items.map((item) => {
        const shrink = options?.shrink?.find((entry) => entry.id === item.id);
        return shrink ? { ...item, size: shrink.size } : item;
      });
      const replaceAt = options?.replaceId ? items.findIndex((item) => item.id === options.replaceId) : -1;
      if (replaceAt >= 0) {
        const replaced = items[replaceAt]!;
        items = items.filter((item) => item.id !== replaced.id);
        // The new widget takes the replaced one's place; its stack stays under it.
        items.splice(replaceAt, 0, replaced.stacked ? { ...added, stacked: true } : added);
      } else {
        items = [...items, added];
      }
      withItems(items);
      captureHomeWidgetAdded(type);
      markFoundHere("home-widgets");
      return id;
    },
    setStacked: (id, stacked) => {
      const items = get().layout.items;
      const index = items.findIndex((item) => item.id === id);
      if (index <= 0 && stacked) return;
      withItems(items.map((item, i) => {
        if (i !== index) return item;
        if (stacked) return { ...item, stacked: true };
        const { stacked: _drop, ...rest } = item;
        return rest;
      }));
    },
    setNarrow: (id, narrow) =>
      withItems(get().layout.items.map((item) => {
        if (item.id !== id) return item;
        if (narrow) return { ...item, narrow: true };
        const { narrow: _drop, ...rest } = item;
        return rest;
      })),
    updateSettings: (id, patch) =>
      withItems(get().layout.items.map((item) => (item.id === id ? { ...item, settings: { ...item.settings, ...patch } } : item))),
    setAppearance: (patch) => commit({ ...get().layout, appearance: { ...get().layout.appearance, ...patch } }),
    setColumns: (columns) => commit({ ...get().layout, columns }),
    setAppShown: (app, shown) => {
      const hidden = get().layout.hiddenApps.filter((entry) => entry !== app);
      commit({ ...get().layout, hiddenApps: shown ? hidden : [...hidden, app] });
    },
    reset: () => commit(defaultHomeLayout()),
    switchPreset: (id) => {
      const { presets, activeId } = get();
      if (id !== activeId && presets.some((preset) => preset.id === id)) save(presets, id);
    },
    cyclePreset: (delta) => {
      const { presets, activeId } = get();
      if (presets.length === 0) return null;
      const index = presets.findIndex((preset) => preset.id === activeId);
      const next = presets[(index + delta + presets.length) % presets.length]!;
      if (next.id !== activeId) save(presets, next.id);
      return next;
    },
    savePresetAs: (rawName) => {
      const { presets, layout } = get();
      const name = cleanPresetName(rawName);
      if (!name || savedPresetCount(presets) >= HOME_LAYOUT_PRESETS_MAX) return null;
      const preset: HomeLayoutPreset = { id: newPresetId(), name: uniqueName(name, presets), layout: structuredClone(layout) };
      save([...presets, preset], preset.id);
      return preset;
    },
    renamePreset: (id, rawName) => {
      const { presets, activeId } = get();
      const name = cleanPresetName(rawName);
      if (!name) return;
      save(presets.map((preset) => (preset.id === id ? { ...preset, name: uniqueName(name, presets, id) } : preset)), activeId);
    },
    deletePreset: (id) => {
      const { presets, activeId } = get();
      if (presets.length <= 1 || !presets.some((preset) => preset.id === id)) return;
      const next = presets.filter((preset) => preset.id !== id);
      save(next, id === activeId ? next[0]!.id : activeId);
    },
  };
});

/** Another window saved layouts: show what it saved (edit mode stays as it is here). */
export function reloadHomeLayoutsFromStorage(): void {
  const layouts = readStoredLayouts();
  useHomeLayoutStore.setState({ presets: layouts.presets, activeId: layouts.activeId, layout: activeLayout(layouts) });
}
