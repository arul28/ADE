import {
  Component,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { create } from "zustand";
import { MotionConfig, motion } from "motion/react";
import { ArrowsInLineHorizontal, ArrowsInLineVertical, DotsSixVertical, EyeSlash, Stack, X } from "@phosphor-icons/react";
import {
  dropLanding,
  layoutCells,
  useHomeLayoutStore,
  type HomeDropTarget,
  type HomeLayoutCell,
  type HomeLayoutItem,
  type HomeWidgetType,
} from "./homeLayout";
import { HOME_CLASS_LABEL, HOME_WIDGET_CATALOG, widgetShape } from "./homeWidgetCatalog";
import {
  GRID_GAP,
  classSpan,
  gridMetrics,
  itemSizeClass,
  packLayout,
  shapeClasses,
  storedSizeFor,
  type GridMetrics,
  type HomeSizeClass,
  type PackResult,
} from "./homeGridPack";
import { WelcomeCardHead } from "../projects/ProjectWelcomeSidePanels";
import { toLayoutPx } from "../../lib/webZoom";
import { Banner } from "../ui/notice";
import { Dialog } from "../ui/dialog";
import { isAdeAvailable } from "../../lib/adeAvailability";

/**
 * The home page's grid. It never scrolls and never leaves a gap: its size
 * comes from the window (more columns on a wider window, as many rows as
 * fit), the layout engine (`homeGridPack.ts`) packs the widgets in order at
 * their size class and hands leftover cells to the widgets that use room
 * well, and what has no room is hidden behind a quiet "N hidden" note.
 * Cells glide to their new places when the layout reflows.
 *
 * Edit mode turns every cell into a tile with its own controls: a handle
 * (drag, or arrow keys) to reorder, the size classes the widget offers,
 * narrower (at most a column and a half, the rest going to its neighbours;
 * offered while the card is wider than that), stack or unstack, and remove.
 * Widget content goes inert while editing so a
 * drag never opens a project by accident.
 *
 * Any card drags: the pressed card is the drag source (a stacked card leaves
 * its stack; a host brings its stack along). Widgets are packed in order, so
 * a drop does not just go "before the card under the pointer": it takes the
 * place in the order that lands the card on the pointer's spot
 * (`dropLanding`), and the drop marker shows that place.
 */

const WIDGET_DRAG_TYPE = "application/x-ade-home-widget";

export type WidgetRenderContext = { item: HomeLayoutItem; stacked: boolean; editing: boolean; preview?: boolean };

/** True while the widget is on screen and the window is visible; widgets that poll pause otherwise. */
const WidgetVisibleContext = createContext(true);
export function useWidgetVisible(): boolean {
  return useContext(WidgetVisibleContext);
}

/**
 * True inside the Add widget gallery's previews: a widget renders as itself
 * but must not switch anything on (the clipboard watch) or take input.
 */
export const WidgetPreviewContext = createContext(false);
export function useWidgetPreview(): boolean {
  return useContext(WidgetPreviewContext);
}

/** The span the grid placed a widget at, in columns (it can grow taller than asked to fit its content; a narrow one can be 1.5 wide). */
const WidgetSpanContext = createContext<{ w: number; h: number } | null>(null);
export function useWidgetSpan(item: HomeLayoutItem): { w: number; h: number } {
  const placed = useContext(WidgetSpanContext);
  if (placed) return placed;
  const shape = widgetShape(item.type);
  return classSpan(shape, itemSizeClass(item, shape));
}

/** The live grid's size, for the gallery's "is there room?" check. */
export const useHomeGridMetrics = create<{
  metrics: GridMetrics | null;
  set: (metrics: GridMetrics) => void;
  /** The width the packed grid actually renders at (it can step down to fewer, centred columns); the hero lines up with it. */
  packedWidth: number | null;
  setPackedWidth: (width: number | null) => void;
  /** Bumped when an empty cell asks for the gallery; edit mode's toolbar opens it (also on mount). */
  pickerRequest: number;
  requestPicker: () => void;
}>((set) => ({
  metrics: null,
  set: (metrics) => set({ metrics }),
  packedWidth: null,
  setPackedWidth: (packedWidth) => set({ packedWidth }),
  pickerRequest: 0,
  requestPicker: () => set((state) => ({ pickerRequest: state.pickerRequest + 1 })),
}));

function useVisibility(ref: React.RefObject<HTMLElement | null>): boolean {
  const [inView, setInView] = useState(true);
  const [pageVisible, setPageVisible] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver((entries) => setInView(entries.some((entry) => entry.isIntersecting)), { threshold: 0 });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  useEffect(() => {
    const update = () => setPageVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return inView && pageVisible;
}

class WidgetBoundary extends Component<{ type: HomeWidgetType; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.warn("[home] widget failed", this.props.type, error, info.componentStack);
  }
  render() {
    if (!this.state.error) return this.props.children;
    const meta = HOME_WIDGET_CATALOG[this.props.type];
    return (
      <section className="kit-card ade-home-card" aria-label={meta.title}>
        <WelcomeCardHead icon={meta.icon} title={meta.title} />
        <Banner
          layout="inline"
          style={{ margin: 10 }}
          model={{
            id: `home-widget-crash-${this.props.type}`,
            tone: "error",
            title: "This widget stopped working.",
            actions: [{ label: "Try again", onClick: () => this.setState({ error: null }) }],
            report: {
              surface: "home_widget",
              code: `home_widget_${this.props.type}_crashed`,
              technicalDetail: this.state.error.message,
            },
          }}
        />
      </section>
    );
  }
}

function WidgetFrame({
  item,
  stacked,
  editing,
  canStack,
  renderWidget,
  dragHandleProps,
  onDragStart,
  onDragEnd,
  dragged,
  span,
  shownClass,
}: {
  item: HomeLayoutItem;
  stacked: boolean;
  editing: boolean;
  canStack: boolean;
  renderWidget: (ctx: WidgetRenderContext) => ReactNode;
  dragHandleProps?: React.ButtonHTMLAttributes<HTMLButtonElement>;
  /** Picks this card up (edit mode): the card itself is the drag source, so a press drags the card under the pointer. */
  onDragStart?: (event: React.DragEvent<HTMLDivElement>) => void;
  onDragEnd?: () => void;
  /** This card alone is being dragged (a stacked widget leaving its stack). */
  dragged?: boolean;
  /** The span the grid placed this widget at (a host only). */
  span?: { w: number; h: number };
  /** The class it is shown at, when the layout had to show a smaller one. */
  shownClass?: HomeSizeClass;
}) {
  const meta = HOME_WIDGET_CATALOG[item.type];
  const ref = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const visible = useVisibility(ref);
  const resize = useHomeLayoutStore((s) => s.resize);
  const remove = useHomeLayoutStore((s) => s.remove);
  const setStacked = useHomeLayoutStore((s) => s.setStacked);
  const setNarrow = useHomeLayoutStore((s) => s.setNarrow);
  useEffect(() => {
    // React 18 has no `inert` prop; set it on the element.
    const element = contentRef.current as (HTMLDivElement & { inert?: boolean }) | null;
    if (element) element.inert = editing;
  }, [editing]);
  // One object per placed size, so the span context does not change (and
  // re-render the widget) on every grid render.
  const spanW = span?.w;
  const spanH = span?.h;
  const spanValue = useMemo(
    () => (stacked || spanW == null || spanH == null ? null : { w: spanW, h: spanH }),
    [stacked, spanW, spanH],
  );
  const content = renderWidget({ item, stacked, editing });
  if (!editing && content == null) return null;
  const shape = widgetShape(item.type);
  const classes = shapeClasses(shape);
  const asked = itemSizeClass(item, shape);
  // Narrower (at most a column and a half) is offered while the card shows
  // wider than that (its class spans two columns, or the page grew it), and
  // while it is on.
  const canNarrow = !stacked && (item.narrow === true || (span != null && span.w > 1.5) || (shape.classes[asked]?.w ?? 1) >= 2);
  return (
    <div
      ref={ref}
      className="ade-home-widget"
      data-stacked={stacked || undefined}
      data-type={item.type}
      data-dragged={dragged || undefined}
      draggable={editing && onDragStart != null}
      onDragStart={editing ? onDragStart : undefined}
      onDragEnd={editing ? onDragEnd : undefined}
    >
      <div ref={contentRef} className="ade-home-widget-content">
        <WidgetVisibleContext.Provider value={visible}>
          <WidgetSpanContext.Provider value={spanValue}>
          <WidgetBoundary type={item.type}>
            {content ?? (
              <section className="kit-card ade-home-card" aria-label={meta.title}>
                <WelcomeCardHead icon={meta.icon} title={meta.title} />
                <div className="ade-home-empty"><span>Hidden while empty.</span></div>
              </section>
            )}
          </WidgetBoundary>
          </WidgetSpanContext.Provider>
        </WidgetVisibleContext.Provider>
      </div>
      {editing ? (
        <div className="ade-home-edit-chrome" data-stacked={stacked || undefined}>
          {!stacked ? (
            <button
              type="button"
              className="ade-home-edit-btn ade-home-edit-handle"
              aria-label={`Move ${meta.title}. Use the arrow keys, or drag.`}
              title="Drag to move · arrow keys work too"
              {...dragHandleProps}
            >
              <DotsSixVertical size={14} weight="bold" />
            </button>
          ) : null}
          <span className="ade-home-edit-name">{meta.title}</span>
          {!stacked && classes.length > 1 ? (
            <div className="ade-home-edit-sizes" role="radiogroup" aria-label={`${meta.title} size`}>
              {classes.map((cls) => {
                const preset = shape.classes[cls]!;
                const squeezed = shownClass != null && shownClass !== asked && cls === asked;
                return (
                  <button
                    key={cls}
                    type="button"
                    role="radio"
                    aria-checked={asked === cls}
                    aria-label={HOME_CLASS_LABEL[cls].long}
                    data-squeezed={squeezed || undefined}
                    title={squeezed
                      ? `${HOME_CLASS_LABEL[cls].long} · no room for it now, shown ${HOME_CLASS_LABEL[shownClass].long.toLowerCase()}`
                      : `${HOME_CLASS_LABEL[cls].long} · ${preset.w} × ${preset.h}`}
                    onClick={() => resize(item.id, storedSizeFor(cls, shape))}
                  >
                    <span className="ade-home-edit-size-long">{HOME_CLASS_LABEL[cls].long}</span>
                    <span className="ade-home-edit-size-short" aria-hidden>{HOME_CLASS_LABEL[cls].short}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
          {canNarrow ? (
            <button
              type="button"
              className="ade-home-edit-btn"
              aria-pressed={item.narrow === true}
              title={item.narrow ? "Narrower · on: at most a column and a half wide. Click for full width" : "Narrower · at most a column and a half wide; its neighbours take the room"}
              aria-label={`Make ${meta.title} narrower`}
              onClick={() => setNarrow(item.id, !item.narrow)}
            >
              <ArrowsInLineHorizontal size={14} />
            </button>
          ) : null}
          {stacked ? (
            <button type="button" className="ade-home-edit-btn" title="Give it its own tile" aria-label={`Unstack ${meta.title}`} onClick={() => setStacked(item.id, false)}>
              <ArrowsInLineVertical size={14} />
            </button>
          ) : canStack ? (
            <button type="button" className="ade-home-edit-btn" title="Stack under the widget before it" aria-label={`Stack ${meta.title} under the widget before it`} onClick={() => setStacked(item.id, true)}>
              <Stack size={14} />
            </button>
          ) : null}
          <button type="button" className="ade-home-edit-btn" data-danger="true" title="Remove" aria-label={`Remove ${meta.title}`} onClick={() => remove(item.id)}>
            <X size={13} weight="bold" />
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Cells glide to their new places on a reflow; sizes snap (scaling text mid-flight reads badly). */
const REFLOW = { type: "spring", stiffness: 520, damping: 42, mass: 0.9 } as const;

/** The shortest row a card's content can sit in at its size class (180 px when the class has no entry). */
function cardMinRowPx(item: HomeLayoutItem, sizeClass: HomeSizeClass | undefined): number {
  const minHeight = sizeClass ? widgetShape(item.type).minHeight[sizeClass] : undefined;
  return minHeight ?? 180;
}

export function HomeWidgetGrid({
  style,
  renderWidget,
  fixedItems,
  minColumnWidth,
  onPackedWidth,
}: {
  /** The page's card-look overrides (opacity and blur tokens), scoped to the widgets. */
  style?: React.CSSProperties;
  renderWidget: (ctx: WidgetRenderContext) => ReactNode;
  /** A project supplies its own cards and keeps the account dashboard's layout separate. */
  fixedItems?: readonly HomeLayoutItem[];
  minColumnWidth?: number;
  onPackedWidth?: (width: number | null) => void;
}) {
  const layout = useHomeLayoutStore((s) => s.layout);
  const editing = useHomeLayoutStore((s) => !fixedItems && s.editing);
  const setEditing = useHomeLayoutStore((s) => s.setEditing);
  const moveCell = useHomeLayoutStore((s) => s.moveCell);
  const nudgeCell = useHomeLayoutStore((s) => s.nudgeCell);
  const setMetrics = useHomeGridMetrics((s) => s.set);
  /** The widget being dragged: a cell's host (it brings its stack), or a stacked widget leaving its stack. */
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<HomeDropTarget | null>(null);
  /** The pointer's last grid spot, so a drag resolves its landing once per spot, not per dragover event. */
  const landingKey = useRef("");
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const fixed = fixedItems != null;

  useLayoutEffect(() => {
    const element = hostRef.current;
    if (!element) return undefined;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      // Layout px, the unit `gridMetrics` packs in.
      const width = toLayoutPx(rect.width);
      const height = toLayoutPx(rect.height);
      setBox((current) => (current && Math.abs(current.width - width) < 1 && Math.abs(current.height - height) < 1 ? current : { width, height }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // A box with no size has not been laid out (a hidden pane, or no layout
  // engine at all): pack for the shipped page's size until it has one.
  const metrics = useMemo(() => {
    if (!box) return null;
    return box.width < 1 || box.height < 1 ? gridMetrics(1120, 640, minColumnWidth) : gridMetrics(box.width, box.height, minColumnWidth);
  }, [box, minColumnWidth]);
  useEffect(() => {
    if (!fixed && metrics) setMetrics(metrics);
  }, [fixed, metrics, setMetrics]);

  const items = fixedItems ?? layout.items;
  const cells = useMemo(() => layoutCells(items), [items]);
  const packed: PackResult | null = useMemo(
    () => (metrics ? packLayout(cells, metrics, widgetShape) : null),
    [cells, metrics],
  );

  const endDrag = useCallback(() => {
    setDragId(null);
    setDropTarget(null);
    landingKey.current = "";
  }, []);
  const startDrag = useCallback((event: React.DragEvent<HTMLDivElement>, id: string, image: Element | null) => {
    // The pressed card's own drag: a stacked card is not its host's cell.
    event.stopPropagation();
    event.dataTransfer.setData(WIDGET_DRAG_TYPE, id);
    event.dataTransfer.effectAllowed = "move";
    if (image instanceof HTMLElement) {
      const rect = image.getBoundingClientRect();
      event.dataTransfer.setDragImage(image, event.clientX - rect.left, event.clientY - rect.top);
    }
    landingKey.current = "";
    setDragId(id);
  }, []);
  // The packer can step down to fewer, narrower-centred columns on a wide
  // window; render the columns and width it chose, not the page's maximum.
  const columns = packed?.columns ?? metrics?.columns ?? 3;
  const gridWidth = packed?.width ?? metrics?.width;
  const setPackedWidth = useHomeGridMetrics((s) => s.setPackedWidth);
  useEffect(() => {
    const publishWidth = fixed ? onPackedWidth : setPackedWidth;
    publishWidth?.(gridWidth ?? null);
    return () => publishWidth?.(null);
  }, [fixed, gridWidth, onPackedWidth, setPackedWidth]);
  const rows = packed?.rows ?? 2;
  // The height each row is drawn at: the rows share the grid's height evenly.
  const drawnRowPx = metrics && packed ? (metrics.height - (rows - 1) * GRID_GAP) / rows : 0;
  // Two tracks per column, so a narrow widget can take a column and a half.
  const gridTemplateColumns = columns === 3
    ? "repeat(2, minmax(0, 1fr)) repeat(4, minmax(0, 0.9fr))"
    : `repeat(${columns * 2}, minmax(0, 1fr))`;
  const hidden = packed?.hidden ?? [];
  const remove = useHomeLayoutStore((s) => s.remove);
  // This window's view of the Clipboard widget, told to main: a widget the
  // layout had no room for does not record unless another window shows it.
  const hasClipboardCell = (cell: HomeLayoutCell) => cell.host.type === "clipboard" || cell.stacked.some((item) => item.type === "clipboard");
  const clipboardView: "shown" | "hidden" | null = packed == null || !cells.some(hasClipboardCell)
    ? null
    : packed.placed.some(({ cell }) => hasClipboardCell(cell)) ? "shown" : "hidden";
  useEffect(() => {
    const bridge = window.ade?.home?.clipboard;
    if (!isAdeAvailable(bridge?.setPresence) || clipboardView == null) return undefined;
    void bridge.setPresence(clipboardView).catch(() => {});
    return () => {
      void bridge.setPresence(null).catch(() => {});
    };
  }, [clipboardView]);
  const shown: Array<{ cell: HomeLayoutCell; x: number; y: number; w: number; h: number; cls?: HomeSizeClass }> = packed?.placed ?? [];

  return (
    <MotionConfig reducedMotion="user">
      <div ref={hostRef} className="ade-home-grid-host">
        <div
          className="ade-home-grid"
          data-editing={editing ? "true" : undefined}
          data-dragging={dragId ? "true" : undefined}
          style={{
            ...style,
            width: gridWidth ? `${gridWidth}px` : undefined,
            gridTemplateColumns,
            gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
            visibility: metrics ? undefined : "hidden",
          }}
        >
          {shown.map(({ cell, x, y, w, h, cls }, index) => {
            const { host, stacked } = cell;
            const marker = dropTarget?.id === host.id && dragId !== host.id ? dropTarget.side : undefined;
            // One row per card (the widget and each card stacked under it):
            // split on the grid's own row lines, so the stack lines up with
            // the cards beside it instead of cutting across a row. Only when
            // every card fits one row; a shorter row would cut its content
            // off, so those cells keep the split sized to their content.
            const rowAligned = stacked.length > 0 && h === 1 + stacked.length
              && cardMinRowPx(host, cls) <= drawnRowPx
              && stacked.every((item) => cardMinRowPx(item, itemSizeClass(item, widgetShape(item.type))) <= drawnRowPx);
            return (
              <motion.div
                key={host.id}
                layout="position"
                transition={REFLOW}
                className="ade-home-cell"
                data-class={cls}
                data-drop={marker}
                data-dragged={dragId === host.id || undefined}
                data-row-aligned={rowAligned || undefined}
                style={{ gridColumn: `${x * 2 + 1} / span ${w * 2}`, gridRow: `${y + 1} / span ${h}` }}
                onDragOver={(event) => {
                  if (!dragId || !event.dataTransfer.types.includes(WIDGET_DRAG_TYPE)) return;
                  event.preventDefault();
                  event.stopPropagation();
                  event.dataTransfer.dropEffect = "move";
                  if (dragId === host.id) {
                    // Over its own cell: it stays where it is.
                    landingKey.current = "";
                    if (dropTarget) setDropTarget(null);
                    return;
                  }
                  // The pointer's spot on the grid (columns, rows), from where
                  // it is inside the card under it.
                  const rect = event.currentTarget.getBoundingClientRect();
                  const fx = Math.min(0.999, Math.max(0, (event.clientX - rect.left) / Math.max(1, rect.width)));
                  const fy = Math.min(0.999, Math.max(0, (event.clientY - rect.top) / Math.max(1, rect.height)));
                  const side = fx < 0.5 ? "before" : "after";
                  const spot = { x: x + fx * w, y: y + fy * h };
                  const key = `${host.id}:${side}:${Math.floor(spot.x * 2)}:${Math.floor(spot.y)}`;
                  if (landingKey.current === key) return;
                  landingKey.current = key;
                  const hovered: HomeDropTarget = { id: host.id, side };
                  setDropTarget(!metrics
                    ? hovered
                    : dropLanding(items, dragId, hovered, spot, (next) => packLayout(next, metrics, widgetShape)));
                }}
                onDragEnter={(event) => {
                  if (dragId) event.stopPropagation();
                }}
                onDragLeave={(event) => {
                  if (dragId) event.stopPropagation();
                }}
                onDrop={(event) => {
                  if (!dragId) return;
                  event.preventDefault();
                  event.stopPropagation();
                  if (dropTarget && dropTarget.id !== dragId) moveCell(dragId, dropTarget.id, dropTarget.side);
                  endDrag();
                }}
              >
                <WidgetFrame
                  item={host}
                  stacked={false}
                  editing={editing}
                  canStack={index > 0}
                  renderWidget={renderWidget}
                  span={{ w, h }}
                  shownClass={cls}
                  onDragStart={(event) => startDrag(event, host.id, event.currentTarget.closest(".ade-home-cell"))}
                  onDragEnd={endDrag}
                  dragHandleProps={{
                    onKeyDown: (event) => {
                      if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
                        event.preventDefault();
                        nudgeCell(host.id, -1);
                      } else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
                        event.preventDefault();
                        nudgeCell(host.id, 1);
                      }
                    },
                  }}
                />
                {stacked.map((item) => (
                  <WidgetFrame
                    key={item.id}
                    item={item}
                    stacked
                    editing={editing}
                    canStack={false}
                    renderWidget={renderWidget}
                    onDragStart={(event) => startDrag(event, item.id, event.currentTarget)}
                    onDragEnd={endDrag}
                    dragged={dragId === item.id}
                  />
                ))}
              </motion.div>
            );
          })}
          {editing && cells.length === 0 ? (
            <div className="ade-home-grid-empty">Your home page is empty. Add a widget to start.</div>
          ) : null}
        </div>
        {hidden.length > 0 && editing ? (
          <div className="ade-home-hidden-note" data-editing="true" role="group" aria-label="Hidden widgets">
            <EyeSlash size={12} aria-hidden />
            <span>{hidden.length} hidden, no room:</span>
            {hidden.map((cell) => {
              const title = HOME_WIDGET_CATALOG[cell.host.type].title;
              return (
                <span key={cell.host.id} className="ade-home-hidden-chip">
                  {title}
                  <button
                    type="button"
                    className="ade-home-edit-btn"
                    data-danger="true"
                    title={`Remove ${title}`}
                    aria-label={`Remove ${title}`}
                    onClick={() => remove(cell.host.id)}
                  >
                    <X size={11} weight="bold" />
                  </button>
                </span>
              );
            })}
          </div>
        ) : hidden.length > 0 ? (
          <button
            type="button"
            className="ade-home-hidden-note"
            title={hidden.map((cell) => HOME_WIDGET_CATALOG[cell.host.type].title).join(", ")}
            onClick={() => fixed ? setShowHidden(true) : setEditing(true)}
          >
            <EyeSlash size={12} aria-hidden />
            <span>{hidden.length} hidden · <u className="ade-home-hidden-link">{fixed ? "Show widgets" : "Edit layout"}</u></span>
          </button>
        ) : null}
        {fixed && showHidden && hidden.length > 0 ? (
          <Dialog open onOpenChange={setShowHidden} title="Project Home widgets" size="lg">
            {hidden.flatMap(({ host, stacked }) => [host, ...stacked]).map((item) => (
              <div key={item.id} className="ade-home-overflow-widget">
                {renderWidget({ item, stacked: false, editing: false })}
              </div>
            ))}
          </Dialog>
        ) : null}
      </div>
    </MotionConfig>
  );
}
