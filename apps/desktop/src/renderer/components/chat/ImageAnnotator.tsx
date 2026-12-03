import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  ArrowCounterClockwise,
  ArrowClockwise,
  ArrowUpRight,
  Circle,
  ClockCounterClockwise,
  Crop,
  Eraser,
  EyeSlash,
  Highlighter,
  NumberCircleOne,
  PencilSimple,
  Square,
  TextT,
  Trash,
} from "@phosphor-icons/react";
import { confirmDialog } from "../ui/dialog";
import { Banner } from "../ui/notice";
import { cn } from "../ui/cn";
import { plainErrorText } from "../../lib/plainError";
import {
  ANNOTATION_COLORS,
  ANNOTATION_STROKE_PRESETS,
  HIGHLIGHTER_OPACITY,
  addMark,
  annotationFont,
  appendStrokePoint,
  arrowGeometry,
  arrowHeadStrokeWidth,
  calloutRadiusForStroke,
  canRedo,
  canUndo,
  clampPoint,
  clearMarks,
  constrainAngle,
  constrainSquare,
  contrastColor,
  createAnnotationState,
  createMarkId,
  createRedactionSeed,
  dragCropHandle,
  ellipsePath,
  eraseMarks,
  fontSizeForStroke,
  hasEdits,
  highlighterWidth,
  hitTestMarks,
  nextCalloutNumber,
  normalizeCrop,
  imageBounds,
  outputBounds,
  rectFromPoints,
  rectanglePath,
  redo,
  setCrop,
  smoothStrokePath,
  strokeWidthFor,
  undo,
  type AnnotationMark,
  type AnnotationPoint,
  type AnnotationRect,
  type AnnotationState,
  type AnnotationStrokePreset,
  type AnnotationTool,
  type BoxMark,
  type CropHandle,
  type TextMeasure,
} from "./imageAnnotationEngine";
import {
  browserTextMeasure,
  createRedactionPreview,
  flattenAnnotationsToPng,
  loadAnnotationImage,
  type RedactionPreview,
} from "./imageAnnotationRaster";
import { CropOverlay, MarksLayer, cropHandleAt, cursorFor, findMarkNode } from "./ImageAnnotatorMarks";

export type ImageAnnotatorSaveResult = {
  data: string;
  mimeType: "image/png";
  width: number;
  height: number;
  /** The data URL the annotator opened: the pixels before this markup. */
  originalDataUrl: string;
};

type ToolSpec = { id: AnnotationTool; label: string; key: string; icon: ReactNode };

const TOOLS: readonly ToolSpec[] = [
  { id: "pen", label: "Pen", key: "D", icon: <PencilSimple size={14} weight="bold" /> },
  { id: "highlighter", label: "Highlighter", key: "H", icon: <Highlighter size={14} weight="bold" /> },
  { id: "arrow", label: "Arrow", key: "A", icon: <ArrowUpRight size={14} weight="bold" /> },
  { id: "rectangle", label: "Rectangle", key: "R", icon: <Square size={14} weight="bold" /> },
  { id: "ellipse", label: "Ellipse", key: "O", icon: <Circle size={14} weight="bold" /> },
  { id: "text", label: "Text label", key: "T", icon: <TextT size={14} weight="bold" /> },
  { id: "callout", label: "Numbered marker", key: "N", icon: <NumberCircleOne size={14} weight="bold" /> },
  { id: "blur", label: "Blur to hide", key: "B", icon: <EyeSlash size={14} weight="bold" /> },
  { id: "crop", label: "Crop", key: "C", icon: <Crop size={14} weight="bold" /> },
  { id: "eraser", label: "Eraser", key: "E", icon: <Eraser size={14} weight="bold" /> },
];

const TOOL_BY_KEY = new Map(TOOLS.map((tool) => [tool.key.toLowerCase(), tool.id]));

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const MOD_LABEL = isMac ? "⌘" : "Ctrl+";
const REDO_HINT = isMac ? "⌘⇧Z" : "Ctrl+Shift+Z or Ctrl+Y";

/** Screen pixels a gesture has to travel before it counts as a shape, not a click. */
const MIN_SHAPE_SCREEN_PX = 3;
const ERASER_SCREEN_TOLERANCE = 7;
const CROP_HANDLE_SCREEN_PX = 10;

type ViewMapping = { scale: number; left: number; top: number };

/**
 * A drag in progress. `pointerId` is the pointer that started it: a second
 * finger or pen never starts, moves or ends another pointer's drag.
 */
type Gesture = (
  | { kind: "stroke"; tool: "pen" | "highlighter"; points: AnnotationPoint[]; size: number; color: string }
  | { kind: "shape"; tool: "arrow" | "rectangle" | "ellipse" | "blur"; anchor: AnnotationPoint; current: AnnotationPoint; size: number; color: string }
  | { kind: "erase"; ids: Set<string> }
  | { kind: "crop"; handle: CropHandle | "new"; origin: AnnotationPoint; start: AnnotationRect }
) & { pointerId: number };

/** Minimum width of the live label field, in screen pixels. */
const TEXT_FIELD_MIN_WIDTH = 80;

/** `layoutBounds` is the rect the label was placed in (the crop, or the whole image). */
type TextDraft = { at: AnnotationPoint; value: string; color: string; fontSize: number; layoutBounds: AnnotationRect };

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
}

/**
 * The image annotator the chat attachment preview opens.
 *
 * It owns opening the picture too: `loadImageDataUrl` is read once per open,
 * or per Retry, so there is one "Opening…" and one load error, here.
 *
 * The picture is an `<svg>` whose viewBox is the image's natural pixel space,
 * so marks are stored and drawn in that one space and the PNG matches the
 * preview. A drag in progress (a stroke, a shape, an erase) is drawn by
 * writing attributes on a couple of draft nodes, not by React state, so a fast
 * pen stroke never re-renders the marks, the toolbar or the image.
 */
export function ImageAnnotator({
  loadImageDataUrl,
  title,
  canRevertToOriginal = false,
  onSave,
  onRevertToOriginal,
  onCancel,
}: {
  /** Reads the pixels to mark up, as a data URL. */
  loadImageDataUrl: () => Promise<string>;
  title: string;
  canRevertToOriginal?: boolean;
  onSave: (result: ImageAnnotatorSaveResult) => Promise<void>;
  onRevertToOriginal?: () => Promise<void>;
  onCancel: () => void;
}) {
  const [source, setSource] = useState<
    | { status: "loading" }
    | { status: "ready"; image: HTMLImageElement; dataUrl: string }
    | { status: "error"; message: string }
  >({ status: "loading" });
  const [loadAttempt, setLoadAttempt] = useState(0);
  // Read when a load starts, so a new loader identity on each parent render
  // never reloads the picture under the user's marks.
  const loaderRef = useRef(loadImageDataUrl);
  loaderRef.current = loadImageDataUrl;

  useEffect(() => {
    let cancelled = false;
    setSource({ status: "loading" });
    Promise.resolve()
      .then(() => loaderRef.current())
      .then(async (dataUrl) => ({ dataUrl, image: await loadAnnotationImage(dataUrl) }))
      .then(({ dataUrl, image }) => {
        if (!cancelled) setSource({ status: "ready", image, dataUrl });
      })
      .catch((error: unknown) => {
        if (!cancelled) setSource({ status: "error", message: plainErrorText(error, "The image couldn't be opened.") });
      });
    return () => {
      cancelled = true;
    };
  }, [loadAttempt]);

  if (source.status === "loading") {
    return (
      <AnnotatorSourceStatus onCancel={onCancel}>
        <div className="flex flex-col items-center gap-3 text-sm text-fg/55">
          <span>Opening {title}…</span>
          <button type="button" className="kit-btn kit-btn-ghost" data-size="sm" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </AnnotatorSourceStatus>
    );
  }
  if (source.status === "error") {
    return (
      <AnnotatorSourceStatus onCancel={onCancel}>
        <Banner
          layout="inline"
          model={{
            id: "annotator-image-error",
            tone: "error",
            title: "The image couldn't be opened for markup",
            detail: source.message,
            report: false,
            actions: [
              { label: "Retry", onClick: () => setLoadAttempt((n) => n + 1) },
              { label: "Cancel", variant: "secondary", onClick: onCancel },
            ],
          }}
        />
      </AnnotatorSourceStatus>
    );
  }
  return (
    <AnnotatorWorkspace
      // A new picture starts a new markup session (fresh history).
      key={source.dataUrl}
      image={source.image}
      imageDataUrl={source.dataUrl}
      canRevertToOriginal={canRevertToOriginal}
      onSave={onSave}
      onRevertToOriginal={onRevertToOriginal}
      onCancel={onCancel}
    />
  );
}

/**
 * The annotator before its picture is open (still reading, or the read
 * failed). Nothing is marked yet, so Escape backs out to the preview at once,
 * never closing the dialog around it: by the key's own bubble when focus is
 * here, else by a window listener (focus left for the dialog's edge), so a
 * read that hangs never traps the user.
 */
function AnnotatorSourceStatus({ onCancel, children }: { onCancel: () => void; children: ReactNode }) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onCancelRef.current();
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, []);
  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className="flex min-h-0 flex-1 items-center justify-center p-6 outline-none"
      data-testid="image-annotator-source"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
    >
      {children}
    </div>
  );
}

function AnnotatorWorkspace({
  image,
  imageDataUrl,
  canRevertToOriginal,
  onSave,
  onRevertToOriginal,
  onCancel,
}: {
  image: HTMLImageElement;
  imageDataUrl: string;
  canRevertToOriginal: boolean;
  onSave: (result: ImageAnnotatorSaveResult) => Promise<void>;
  onRevertToOriginal?: () => Promise<void>;
  onCancel: () => void;
}) {
  const [state, setState] = useState<AnnotationState>(() =>
    createAnnotationState(image.naturalWidth || image.width, image.naturalHeight || image.height),
  );
  const instanceId = useId().replace(/:/g, "");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const draftPathRef = useRef<SVGPathElement | null>(null);
  const draftHeadRef = useRef<SVGPathElement | null>(null);
  const gestureRef = useRef<Gesture | null>(null);

  const [tool, setToolState] = useState<AnnotationTool>("pen");
  const lastDrawingToolRef = useRef<AnnotationTool>("pen");
  const [color, setColor] = useState(ANNOTATION_COLORS[0]!.value);
  const [strokePreset, setStrokePreset] = useState<AnnotationStrokePreset>("medium");
  const [textDraft, setTextDraftState] = useState<TextDraft | null>(null);
  // Mirrors `textDraft` so a commit reads it once: Enter, then the blur that
  // follows the field's removal, must not add the label twice.
  const textDraftRef = useRef<TextDraft | null>(null);
  const setTextDraft = useCallback((next: TextDraft | null) => {
    textDraftRef.current = next;
    setTextDraftState(next);
  }, []);
  const [cropDraft, setCropDraft] = useState<AnnotationRect | null>(null);
  const [busy, setBusy] = useState<null | "saving" | "reverting">(null);
  // Set before the first await of a save or revert, so a second Cmd/Ctrl+Enter
  // or a click right after one never starts a second run before `busy` renders.
  const busyRef = useRef(false);
  const [error, setError] = useState<{ title: string; message: string } | null>(null);
  // True while the discard confirm is open, so a second Escape or Cancel never stacks another.
  const confirmingDiscardRef = useRef(false);
  const discardAbortRef = useRef<AbortController | null>(null);
  const [layoutTick, setLayoutTick] = useState(0);

  const doc = state.doc;
  const bounds = useMemo(() => outputBounds(doc), [doc]);
  // Marks lay out in the whole image unless they carry their own
  // `layoutBounds`, so a crop clips them without moving them; `bounds` places
  // and sizes new marks.
  const layoutBounds = useMemo(() => imageBounds(doc), [doc]);
  const cropping = tool === "crop";
  // While cropping the whole image shows, so the crop can grow back out.
  const view: AnnotationRect = cropping ? { x: 0, y: 0, width: doc.width, height: doc.height } : bounds;
  const measure = useMemo<TextMeasure>(() => browserTextMeasure(), []);
  // Each blur mark's preview is computed once (a mark never changes in place),
  // from the same blocks the PNG gets.
  const redactionFor = useMemo(() => {
    const cache = new WeakMap<BoxMark, RedactionPreview | null>();
    const size = { width: doc.width, height: doc.height };
    return (mark: BoxMark): RedactionPreview | null => {
      let preview = cache.get(mark);
      if (preview === undefined) {
        preview = createRedactionPreview(size, mark);
        cache.set(mark, preview);
      }
      return preview;
    };
  }, [doc.width, doc.height]);
  const dirty = canUndo(state) || hasEdits(doc);

  // Focus lands on the annotator so its shortcuts work straight away. A
  // discard confirm still open when the annotator goes away is withdrawn.
  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
    return () => discardAbortRef.current?.abort();
  }, []);

  // The text field is placed in screen pixels; re-place it when the stage resizes.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => setLayoutTick((n) => n + 1));
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  const mapping = useCallback((): ViewMapping => {
    const svg = svgRef.current;
    const rect = svg?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { scale: 1, left: rect?.left ?? 0, top: rect?.top ?? 0 };
    const scale = Math.min(rect.width / view.width, rect.height / view.height);
    return {
      scale,
      left: rect.left + (rect.width - view.width * scale) / 2,
      top: rect.top + (rect.height - view.height * scale) / 2,
    };
  }, [view.width, view.height]);

  const toNatural = useCallback((clientX: number, clientY: number, m: ViewMapping = mapping()): AnnotationPoint => ({
    x: view.x + (clientX - m.left) / m.scale,
    y: view.y + (clientY - m.top) / m.scale,
  }), [mapping, view.x, view.y]);

  const focusRoot = () => rootRef.current?.focus({ preventScroll: true });

  // ---- text labels ----

  const commitText = useCallback(() => {
    // No edit lands while a save or revert is in flight: the PNG being
    // written (or the original being put back) is what the user chose.
    if (busyRef.current) return;
    const draft = textDraftRef.current;
    if (!draft) return;
    setTextDraft(null);
    const mark = textMarkFromDraft(draft);
    if (mark) setState((previous) => addMark(previous, mark));
  }, [setTextDraft]);

  const cancelText = useCallback(() => setTextDraft(null), [setTextDraft]);

  // ---- tools ----

  const setTool = useCallback((next: AnnotationTool) => {
    if (busyRef.current) return;
    if (textDraft) commitText();
    setToolState((current) => {
      if (current !== "crop") lastDrawingToolRef.current = current;
      return next;
    });
    if (next === "crop") setCropDraft(doc.crop ?? { x: 0, y: 0, width: doc.width, height: doc.height });
    else setCropDraft(null);
  }, [commitText, doc.crop, doc.width, doc.height, textDraft]);

  const leaveCrop = useCallback(() => {
    if (busyRef.current) return;
    setCropDraft(null);
    setToolState(lastDrawingToolRef.current === "crop" ? "pen" : lastDrawingToolRef.current);
  }, []);

  const applyCrop = () => {
    if (busyRef.current) return;
    if (cropDraft) setState((previous) => setCrop(previous, cropDraft));
    leaveCrop();
    focusRoot();
  };

  const resetCrop = () => {
    if (busyRef.current) return;
    setState((previous) => setCrop(previous, null));
    setCropDraft({ x: 0, y: 0, width: doc.width, height: doc.height });
    focusRoot();
  };

  const doUndo = () => {
    if (busyRef.current) return;
    if (textDraft) cancelText();
    setState(undo);
  };
  const doRedo = () => {
    if (busyRef.current) return;
    setState(redo);
  };
  const doClear = () => {
    if (busyRef.current) return;
    setState(clearMarks);
  };

  // ---- save / revert / cancel ----

  const save = async () => {
    if (busyRef.current) return;
    let current = state;
    // A drag still under the pointer (Cmd/Ctrl+Enter before release) is part
    // of what the user sees and is saving: a blur box mid-drag must never be
    // left out of the PNG.
    const gesture = gestureRef.current;
    if (gesture) {
      if (gesture.kind === "crop") {
        cancelGesture();
      } else {
        gestureRef.current = null;
        clearDraft();
        const finished = finishGesture(gesture, mapping().scale);
        if (finished) {
          current = applyFinishedGesture(current, finished);
          const next = current;
          setState(() => next);
        }
      }
    }
    const draft = textDraftRef.current;
    if (draft) {
      // A label still being typed is part of what the user is saving.
      setTextDraft(null);
      const mark = textMarkFromDraft(draft);
      if (mark) {
        current = addMark(current, mark);
        const next = current;
        setState(() => next);
      }
    }
    if (!hasEdits(current.doc)) {
      onCancel();
      return;
    }
    busyRef.current = true;
    setBusy("saving");
    setError(null);
    try {
      const result = await flattenAnnotationsToPng(image, current.doc);
      await onSave({ ...result, originalDataUrl: imageDataUrl });
    } catch (saveError) {
      setError({ title: "Couldn't save the markup", message: plainErrorText(saveError, "The marked-up image couldn't be saved.") });
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };

  const revert = async () => {
    if (busyRef.current || !onRevertToOriginal) return;
    busyRef.current = true;
    setBusy("reverting");
    setError(null);
    try {
      await onRevertToOriginal();
    } catch (revertError) {
      setError({ title: "Couldn't restore the original", message: plainErrorText(revertError, "The original image couldn't be restored.") });
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };

  const requestCancel = async () => {
    if (busyRef.current || confirmingDiscardRef.current) return;
    if (!dirty) {
      onCancel();
      return;
    }
    confirmingDiscardRef.current = true;
    const abort = new AbortController();
    discardAbortRef.current = abort;
    try {
      const discard = await confirmDialog({
        title: "Discard your markup?",
        message: "Your unsaved annotations will be lost.",
        confirmLabel: "Discard",
        destructive: true,
        signal: abort.signal,
      });
      if (abort.signal.aborted) return;
      if (discard) onCancel();
      else focusRoot();
    } finally {
      confirmingDiscardRef.current = false;
      if (discardAbortRef.current === abort) discardAbortRef.current = null;
    }
  };

  // ---- keyboard ----

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isTypingTarget(event.target)) return;
    if (busyRef.current) {
      // Nothing changes while a save or revert runs, and Escape must not
      // close the dialog around it either.
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (gestureRef.current) {
        cancelGesture();
        return;
      }
      if (cropping) {
        leaveCrop();
        return;
      }
      void requestCancel();
      return;
    }
    if (mod && key === "z") {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) doRedo();
      else doUndo();
      return;
    }
    if (event.ctrlKey && !event.metaKey && key === "y") {
      event.preventDefault();
      event.stopPropagation();
      doRedo();
      return;
    }
    if (mod && event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      void save();
      return;
    }
    if (cropping && event.key === "Enter" && event.target === rootRef.current) {
      event.preventDefault();
      event.stopPropagation();
      applyCrop();
      return;
    }
    if (mod || event.altKey) return;
    const next = TOOL_BY_KEY.get(key);
    if (next) {
      event.preventDefault();
      event.stopPropagation();
      setTool(next);
    }
  };

  // ---- pointer ----

  const clearDraft = () => {
    draftPathRef.current?.setAttribute("d", "");
    draftHeadRef.current?.setAttribute("d", "");
  };

  const restoreErased = (ids: Iterable<string>) => {
    const svg = svgRef.current;
    if (!svg) return;
    for (const id of ids) findMarkNode(svg, id)?.removeAttribute("opacity");
  };

  function cancelGesture() {
    const gesture = gestureRef.current;
    gestureRef.current = null;
    if (!gesture) return;
    if (gesture.kind === "erase") restoreErased(gesture.ids);
    if (gesture.kind === "crop") setCropDraft(gesture.start);
    clearDraft();
  }

  const drawShapeDraft = (gesture: Extract<Gesture, { kind: "shape" }>) => {
    const path = draftPathRef.current;
    const head = draftHeadRef.current;
    if (!path || !head) return;
    path.setAttribute("stroke", gesture.tool === "blur" ? "currentColor" : gesture.color);
    path.setAttribute("stroke-width", String(gesture.tool === "blur" ? Math.max(1, 1.5 / mapping().scale) : gesture.size));
    path.setAttribute("stroke-dasharray", gesture.tool === "blur" ? `${6 / mapping().scale} ${4 / mapping().scale}` : "");
    path.setAttribute("opacity", "1");
    head.setAttribute("fill", gesture.color);
    head.setAttribute("stroke", gesture.color);
    head.setAttribute("stroke-width", String(arrowHeadStrokeWidth(gesture.size)));
    if (gesture.tool === "arrow") {
      const geometry = arrowGeometry(gesture.anchor, gesture.current, gesture.size, layoutBounds);
      path.setAttribute("d", geometry.shaft);
      head.setAttribute("d", geometry.head);
      return;
    }
    head.setAttribute("d", "");
    const rect = rectFromPoints(gesture.anchor, gesture.current);
    path.setAttribute("d", gesture.tool === "ellipse" ? ellipsePath(rect) : rectanglePath(rect, gesture.tool === "blur" ? 0 : gesture.size));
  };

  const eraseAt = (gesture: Extract<Gesture, { kind: "erase" }>, point: AnnotationPoint, m: ViewMapping) => {
    const candidates = doc.marks.filter((mark) => !gesture.ids.has(mark.id));
    const hit = hitTestMarks(candidates, point, ERASER_SCREEN_TOLERANCE / m.scale, layoutBounds, measure);
    if (!hit) return;
    gesture.ids.add(hit.id);
    if (svgRef.current) findMarkNode(svgRef.current, hit.id)?.setAttribute("opacity", "0.2");
  };

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    // One drag at a time: a second pointer while one is down is ignored.
    if (event.button !== 0 || busyRef.current || gestureRef.current) return;
    const pointerId = event.pointerId;
    const m = mapping();
    const raw = toNatural(event.clientX, event.clientY, m);
    const point = clampPoint(raw, cropping ? view : bounds);
    setError(null);

    if (tool === "text") {
      event.preventDefault();
      if (textDraft) {
        commitText();
        return;
      }
      setTextDraft({
        at: point,
        value: "",
        color,
        fontSize: fontSizeForStroke(strokeWidthFor(strokePreset, bounds), bounds),
        layoutBounds: bounds,
      });
      return;
    }
    if (textDraft) commitText();
    focusRoot();

    if (tool === "callout") {
      const size = strokeWidthFor(strokePreset, bounds);
      setState((previous) => addMark(previous, {
        id: createMarkId(),
        kind: "callout",
        at: point,
        number: nextCalloutNumber(previous.doc),
        radius: calloutRadiusForStroke(size, bounds),
        color,
        size,
        layoutBounds: bounds,
      }));
      return;
    }

    event.currentTarget.setPointerCapture?.(event.pointerId);
    const size = strokeWidthFor(strokePreset, bounds);
    if (tool === "pen" || tool === "highlighter") {
      const gesture: Gesture = { kind: "stroke", tool, points: [point], size, color, pointerId };
      gestureRef.current = gesture;
      const path = draftPathRef.current;
      if (path) {
        path.setAttribute("stroke", color);
        path.setAttribute("stroke-width", String(tool === "highlighter" ? highlighterWidth(size) : size));
        path.setAttribute("stroke-dasharray", "");
        path.setAttribute("opacity", tool === "highlighter" ? String(HIGHLIGHTER_OPACITY) : "1");
        path.setAttribute("d", smoothStrokePath(gesture.points));
      }
      return;
    }
    if (tool === "arrow" || tool === "rectangle" || tool === "ellipse" || tool === "blur") {
      gestureRef.current = { kind: "shape", tool, anchor: point, current: point, size, color, pointerId };
      return;
    }
    if (tool === "eraser") {
      const gesture: Gesture = { kind: "erase", ids: new Set(), pointerId };
      gestureRef.current = gesture;
      eraseAt(gesture, raw, m);
      return;
    }
    if (tool === "crop") {
      const start = cropDraft ?? { x: 0, y: 0, width: doc.width, height: doc.height };
      const handle = cropHandleAt(start, raw, CROP_HANDLE_SCREEN_PX / m.scale);
      gestureRef.current = { kind: "crop", handle: handle ?? "new", origin: point, start, pointerId };
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const m = mapping();
    const native = event.nativeEvent;
    const samples = gesture.kind === "stroke" && typeof native.getCoalescedEvents === "function"
      ? native.getCoalescedEvents()
      : [];
    const events = samples.length > 0 ? samples : [native];
    if (gesture.kind === "stroke") {
      let changed = false;
      for (const sample of events) {
        const point = clampPoint(toNatural(sample.clientX, sample.clientY, m), bounds);
        changed = appendStrokePoint(gesture.points, point, 1.25 / m.scale) || changed;
      }
      if (changed) draftPathRef.current?.setAttribute("d", smoothStrokePath(gesture.points));
      return;
    }
    const raw = toNatural(event.clientX, event.clientY, m);
    if (gesture.kind === "shape") {
      let current = clampPoint(raw, bounds);
      if (event.shiftKey) {
        current = clampPoint(gesture.tool === "arrow" ? constrainAngle(gesture.anchor, current) : constrainSquare(gesture.anchor, current), bounds);
      }
      gesture.current = current;
      drawShapeDraft(gesture);
      return;
    }
    if (gesture.kind === "erase") {
      eraseAt(gesture, raw, m);
      return;
    }
    if (gesture.kind === "crop") {
      const point = clampPoint(raw, view);
      if (gesture.handle === "new") {
        setCropDraft(rectFromPoints(gesture.origin, point));
      } else {
        setCropDraft(dragCropHandle(gesture.start, gesture.handle, { x: point.x - gesture.origin.x, y: point.y - gesture.origin.y }, doc));
      }
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    gestureRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    const m = mapping();
    clearDraft();
    if (gesture.kind !== "crop") {
      const finished = finishGesture(gesture, m.scale);
      if (finished) setState((previous) => applyFinishedGesture(previous, finished));
      return;
    }
    setCropDraft((draft) => {
      if (!draft) return draft;
      // A click without a drag keeps the old rect instead of a sliver.
      if (gesture.handle === "new" && (draft.width < MIN_SHAPE_SCREEN_PX / m.scale || draft.height < MIN_SHAPE_SCREEN_PX / m.scale)) return gesture.start;
      return normalizeCrop(draft, doc);
    });
  };

  const handlePointerCancel = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (gestureRef.current?.pointerId === event.pointerId) cancelGesture();
  };

  // ---- text field placement ----

  const textFieldStyle = useMemo(() => {
    if (!textDraft) return null;
    void layoutTick;
    const svg = svgRef.current;
    const stage = stageRef.current;
    if (!svg || !stage) return null;
    const m = mapping();
    const stageRect = stage.getBoundingClientRect();
    const fontPx = Math.max(10, textDraft.fontSize * m.scale);
    const anchorLeft = m.left - stageRect.left + (textDraft.at.x - view.x) * m.scale;
    // The field is at least TEXT_FIELD_MIN_WIDTH wide; near the right edge it
    // slides left so it stays inside the stage. Only the field moves: the
    // label's anchor (`textDraft.at`) is unchanged, and the final layout
    // slides it inside the image the same way.
    const left = Math.max(0, Math.min(anchorLeft, stageRect.width - TEXT_FIELD_MIN_WIDTH));
    const top = m.top - stageRect.top + (textDraft.at.y - view.y) * m.scale - fontPx * 0.65;
    const maxWidth = Math.max(TEXT_FIELD_MIN_WIDTH, m.left - stageRect.left + (bounds.x + bounds.width - view.x) * m.scale - left - 4);
    const outline = contrastColor(textDraft.color);
    return {
      left,
      top,
      maxWidth,
      fontSize: fontPx,
      color: textDraft.color,
      font: annotationFont(fontPx),
      textShadow: `0 0 2px ${outline}, 0 0 2px ${outline}, 0 0 1px ${outline}`,
      caretColor: textDraft.color,
    };
  }, [textDraft, layoutTick, mapping, view.x, view.y, bounds]);

  const saving = busy === "saving";
  const reverting = busy === "reverting";

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className="flex min-h-0 flex-1 flex-col outline-none"
      onKeyDown={handleKeyDown}
      data-testid="image-annotator"
    >
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-fg/8 px-2 py-1.5">
        <div className="kit-seg" role="toolbar" aria-label="Markup tools">
          {TOOLS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              aria-pressed={tool === entry.id}
              aria-label={entry.label}
              title={`${entry.label} (${entry.key})`}
              data-tool={entry.id}
              className="inline-grid place-items-center"
              style={{ width: 26, padding: 0 }}
              onClick={() => setTool(entry.id)}
            >
              {entry.icon}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1" role="radiogroup" aria-label="Color">
          {ANNOTATION_COLORS.map((entry, index) => (
            <button
              key={entry.id}
              type="button"
              role="radio"
              aria-checked={color === entry.value}
              tabIndex={color === entry.value ? 0 : -1}
              aria-label={entry.label}
              title={entry.label}
              className={cn(
                "h-4 w-4 shrink-0 rounded-full border transition-shadow",
                color === entry.value
                  ? "border-fg/70 shadow-[0_0_0_2px_color-mix(in_srgb,var(--color-fg)_35%,transparent)]"
                  : "border-fg/20 hover:border-fg/45",
              )}
              style={{ background: entry.value }}
              onClick={(event) => {
                setColor(entry.value);
                // A pointer click hands the keys back to the canvas; Space on
                // the focused radio keeps focus in the group.
                if (event.detail !== 0) focusRoot();
              }}
              onKeyDown={(event) => handleRadioKeyDown(event, index, ANNOTATION_COLORS.length, (next) => setColor(ANNOTATION_COLORS[next]!.value))}
            />
          ))}
        </div>
        <div className="kit-seg" role="radiogroup" aria-label="Stroke">
          {ANNOTATION_STROKE_PRESETS.map((entry, index) => (
            <button
              key={entry.id}
              type="button"
              role="radio"
              aria-checked={strokePreset === entry.id}
              tabIndex={strokePreset === entry.id ? 0 : -1}
              aria-label={`${entry.label} stroke`}
              title={`${entry.label} stroke`}
              className="inline-grid place-items-center"
              style={{ width: 26, padding: 0 }}
              onClick={(event) => {
                setStrokePreset(entry.id);
                if (event.detail !== 0) focusRoot();
              }}
              onKeyDown={(event) => handleRadioKeyDown(event, index, ANNOTATION_STROKE_PRESETS.length, (next) => setStrokePreset(ANNOTATION_STROKE_PRESETS[next]!.id))}
            >
              <span className="block rounded-full bg-current" style={{ width: entry.width + 2, height: entry.width + 2 }} />
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="kit-icon-btn"
            aria-label="Undo"
            title={`Undo (${MOD_LABEL}Z)`}
            disabled={!canUndo(state) || Boolean(busy)}
            onClick={doUndo}
          >
            <ArrowCounterClockwise size={14} weight="bold" />
          </button>
          <button
            type="button"
            className="kit-icon-btn"
            aria-label="Redo"
            title={`Redo (${REDO_HINT})`}
            disabled={!canRedo(state) || Boolean(busy)}
            onClick={doRedo}
          >
            <ArrowClockwise size={14} weight="bold" />
          </button>
          <button
            type="button"
            className="kit-icon-btn"
            aria-label="Clear marks"
            title="Clear marks"
            disabled={doc.marks.length === 0 || Boolean(busy)}
            onClick={doClear}
          >
            <Trash size={14} weight="bold" />
          </button>
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          {canRevertToOriginal && onRevertToOriginal ? (
            <button
              type="button"
              className="kit-btn kit-btn-ghost"
              data-size="sm"
              title="Put back the image as it was before markup"
              disabled={Boolean(busy)}
              onClick={() => void revert()}
            >
              <ClockCounterClockwise size={13} weight="bold" />
              {reverting ? "Reverting…" : "Revert to original"}
            </button>
          ) : null}
          <button type="button" className="kit-btn kit-btn-ghost" data-size="sm" disabled={Boolean(busy)} onClick={() => void requestCancel()}>
            Cancel
          </button>
          <button
            type="button"
            className="kit-btn kit-btn-primary"
            data-size="sm"
            title={`Done (${MOD_LABEL}Enter)`}
            disabled={Boolean(busy)}
            aria-busy={saving}
            onClick={() => void save()}
          >
            {saving ? "Saving…" : "Done"}
          </button>
        </div>
      </div>
      {cropping ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-fg/8 px-3 py-1.5 text-[11px] text-fg/60">
          <span className="min-w-0 flex-1">Drag the corners or edges, or draw a new area.</span>
          <button type="button" className="kit-btn kit-btn-ghost" data-size="sm" disabled={!doc.crop} onClick={resetCrop}>
            Reset crop
          </button>
          <button type="button" className="kit-btn kit-btn-ghost" data-size="sm" onClick={leaveCrop}>
            Cancel
          </button>
          <button type="button" className="kit-btn kit-btn-primary" data-size="sm" onClick={applyCrop}>
            Apply crop
          </button>
        </div>
      ) : null}
      {error ? (
        <div className="shrink-0 px-2 pt-2">
          <Banner
            layout="inline"
            model={{
              id: "annotator-save-error",
              tone: "error",
              title: error.title,
              detail: error.message,
              dismiss: { onDismiss: () => setError(null) },
            }}
          />
        </div>
      ) : null}
      <div
        ref={stageRef}
        className="relative flex min-h-[160px] flex-1 items-center justify-center overflow-hidden p-3"
      >
        <svg
          ref={svgRef}
          className="h-full w-full touch-none select-none"
          viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
          preserveAspectRatio="xMidYMid meet"
          style={{ cursor: cursorFor(tool), color: "rgba(255,255,255,0.9)" }}
          aria-label="Image being marked up"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onLostPointerCapture={(event) => {
            if (gestureRef.current?.pointerId === event.pointerId) cancelGesture();
          }}
        >
          <defs>
            <clipPath id={`${instanceId}-bounds`}>
              <rect x={bounds.x} y={bounds.y} width={bounds.width} height={bounds.height} />
            </clipPath>
          </defs>
          <image href={imageDataUrl} x={0} y={0} width={doc.width} height={doc.height} preserveAspectRatio="none" />
          <g clipPath={cropping ? undefined : `url(#${instanceId}-bounds)`}>
            <MarksLayer
              marks={doc.marks}
              bounds={layoutBounds}
              measure={measure}
              redactionFor={redactionFor}
              instanceId={instanceId}
            />
            <path ref={draftPathRef} fill="none" strokeLinecap="round" strokeLinejoin="round" pointerEvents="none" />
            <path ref={draftHeadRef} strokeLinejoin="round" pointerEvents="none" />
          </g>
          {cropping && cropDraft ? <CropOverlay rect={cropDraft} doc={doc} handleSize={CROP_HANDLE_SCREEN_PX / mapping().scale} /> : null}
        </svg>
        {textDraft && textFieldStyle ? (
          <textarea
            // Focused on mount so the user types straight away.
            autoFocus
            aria-label="Text label"
            placeholder="Type a label"
            rows={Math.max(1, textDraft.value.split("\n").length)}
            value={textDraft.value}
            className="absolute resize-none overflow-hidden border-0 bg-transparent p-0 leading-tight outline-none placeholder:text-white/45"
            style={{
              ...textFieldStyle,
              minWidth: TEXT_FIELD_MIN_WIDTH,
              fieldSizing: "content",
            } as CSSProperties}
            onChange={(event) => {
              const draft = textDraftRef.current;
              if (draft) setTextDraft({ ...draft, value: event.target.value });
            }}
            onKeyDown={(event) => {
              // The label owns its keys: tool letters, undo and Escape never reach
              // the annotator or the preview dialog while typing.
              event.stopPropagation();
              // Escape or Enter finishes the label; Shift+Enter adds a line.
              if (event.key === "Escape" || (event.key === "Enter" && !event.shiftKey)) {
                event.preventDefault();
                commitText();
                focusRoot();
              }
            }}
            onBlur={() => commitText()}
          />
        ) : null}
        <span className="sr-only" aria-live="polite">
          {saving ? "Saving the marked-up image" : ""}
        </span>
      </div>
    </div>
  );
}

type FinishedGesture = { kind: "add"; mark: AnnotationMark } | { kind: "erase"; ids: ReadonlySet<string> };

/**
 * What a drag adds (or erases) once it ends, at `scale` screen pixels per
 * image pixel; null for a click too small to count. Ids and blur seeds are
 * made here, once, never inside a state updater.
 */
function finishGesture(gesture: Exclude<Gesture, { kind: "crop" }>, scale: number): FinishedGesture | null {
  if (gesture.kind === "stroke") {
    return { kind: "add", mark: { id: createMarkId(), kind: gesture.tool, points: gesture.points, color: gesture.color, size: gesture.size } };
  }
  if (gesture.kind === "erase") {
    return gesture.ids.size > 0 ? { kind: "erase", ids: gesture.ids } : null;
  }
  const minimum = MIN_SHAPE_SCREEN_PX / scale;
  if (gesture.tool === "arrow") {
    if (Math.hypot(gesture.current.x - gesture.anchor.x, gesture.current.y - gesture.anchor.y) < minimum * 2) return null;
    return { kind: "add", mark: { id: createMarkId(), kind: "arrow", from: gesture.anchor, to: gesture.current, color: gesture.color, size: gesture.size } };
  }
  const rect = rectFromPoints(gesture.anchor, gesture.current);
  if (rect.width < minimum || rect.height < minimum) return null;
  const mark: BoxMark = { id: createMarkId(), kind: gesture.tool, rect, color: gesture.color, size: gesture.size };
  if (mark.kind === "blur") mark.seed = createRedactionSeed();
  return { kind: "add", mark };
}

function applyFinishedGesture(state: AnnotationState, finished: FinishedGesture): AnnotationState {
  return finished.kind === "add" ? addMark(state, finished.mark) : eraseMarks(state, finished.ids);
}

/**
 * Arrow keys inside a radio group: Left/Up picks the previous option and
 * Right/Down the next (wrapping), and focus moves to the newly picked radio,
 * as the ARIA radio group pattern expects.
 */
function handleRadioKeyDown(
  event: ReactKeyboardEvent<HTMLButtonElement>,
  index: number,
  count: number,
  select: (next: number) => void,
): void {
  let step = 0;
  if (event.key === "ArrowLeft" || event.key === "ArrowUp") step = -1;
  else if (event.key === "ArrowRight" || event.key === "ArrowDown") step = 1;
  if (step === 0 || count === 0) return;
  event.preventDefault();
  event.stopPropagation();
  const next = (index + step + count) % count;
  select(next);
  const radios = event.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="radio"]');
  radios?.[next]?.focus({ preventScroll: true });
}

function textMarkFromDraft(draft: TextDraft): AnnotationMark | null {
  const text = draft.value.replace(/\s+$/, "");
  if (!text.trim()) return null;
  const { at, fontSize, color, layoutBounds } = draft;
  return { id: createMarkId(), kind: "text", at, text, fontSize, color, size: 0, layoutBounds };
}
