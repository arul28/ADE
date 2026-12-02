import {
  memo,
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
  browserTextMeasure,
  calloutCenter,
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
  createMosaicDataUrl,
  dragCropHandle,
  ellipsePath,
  eraseMarks,
  flattenAnnotationsToPng,
  fontSizeForStroke,
  hasEdits,
  highlighterWidth,
  hitTestMarks,
  layoutTextLabel,
  loadAnnotationImage,
  mosaicBlockSize,
  nextCalloutNumber,
  normalizeCrop,
  outputBounds,
  rectFromPoints,
  rectanglePath,
  redo,
  setCrop,
  smoothStrokePath,
  strokeWidthFor,
  undo,
  type AnnotationDocument,
  type AnnotationMark,
  type AnnotationPoint,
  type AnnotationRect,
  type AnnotationState,
  type AnnotationStrokePreset,
  type AnnotationTool,
  type CropHandle,
  type TextMeasure,
} from "./imageAnnotationEngine";

export type ImageAnnotatorSaveResult = {
  data: string;
  mimeType: "image/png";
  width: number;
  height: number;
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

type Gesture =
  | { kind: "stroke"; tool: "pen" | "highlighter"; points: AnnotationPoint[]; size: number; color: string }
  | { kind: "shape"; tool: "arrow" | "rectangle" | "ellipse" | "blur"; anchor: AnnotationPoint; current: AnnotationPoint; size: number; color: string }
  | { kind: "erase"; ids: Set<string> }
  | { kind: "crop"; handle: CropHandle | "new"; origin: AnnotationPoint; start: AnnotationRect };

type TextDraft = { at: AnnotationPoint; value: string; color: string; fontSize: number };

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
}

/**
 * The image annotator the chat attachment preview opens.
 *
 * The picture is an `<svg>` whose viewBox is the image's natural pixel space,
 * so marks are stored and drawn in that one space and the PNG matches the
 * preview. A drag in progress (a stroke, a shape, an erase) is drawn by
 * writing attributes on a couple of draft nodes, not by React state, so a fast
 * pen stroke never re-renders the marks, the toolbar or the image.
 */
export function ImageAnnotator({
  imageDataUrl,
  title,
  canRevertToOriginal = false,
  onSave,
  onRevertToOriginal,
  onCancel,
}: {
  imageDataUrl: string;
  title: string;
  canRevertToOriginal?: boolean;
  onSave: (result: ImageAnnotatorSaveResult) => Promise<void>;
  onRevertToOriginal?: () => Promise<void>;
  onCancel: () => void;
}) {
  const [imageState, setImageState] = useState<
    | { status: "loading" }
    | { status: "ready"; image: HTMLImageElement }
    | { status: "error"; message: string }
  >({ status: "loading" });
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [state, setState] = useState<AnnotationState | null>(null);

  useEffect(() => {
    let cancelled = false;
    setImageState({ status: "loading" });
    loadAnnotationImage(imageDataUrl)
      .then((image) => {
        if (cancelled) return;
        setImageState({ status: "ready", image });
        setState(createAnnotationState(image.naturalWidth || image.width, image.naturalHeight || image.height));
      })
      .catch((error: unknown) => {
        if (!cancelled) setImageState({ status: "error", message: plainErrorText(error, "The image couldn't be opened.") });
      });
    return () => {
      cancelled = true;
    };
  }, [imageDataUrl, loadAttempt]);

  if (imageState.status === "loading" || (imageState.status === "ready" && !state)) {
    return <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-sm text-fg/55">Opening {title}…</div>;
  }
  if (imageState.status === "error") {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <Banner
          layout="inline"
          model={{
            id: "annotator-image-error",
            tone: "error",
            title: "The image couldn't be opened for markup",
            detail: imageState.message,
            report: false,
            actions: [
              { label: "Retry", onClick: () => setLoadAttempt((n) => n + 1) },
              { label: "Cancel", variant: "secondary", onClick: onCancel },
            ],
          }}
        />
      </div>
    );
  }
  return (
    <AnnotatorWorkspace
      image={imageState.image}
      imageDataUrl={imageDataUrl}
      state={state!}
      setState={setState}
      canRevertToOriginal={canRevertToOriginal}
      onSave={onSave}
      onRevertToOriginal={onRevertToOriginal}
      onCancel={onCancel}
    />
  );
}

function AnnotatorWorkspace({
  image,
  imageDataUrl,
  state,
  setState,
  canRevertToOriginal,
  onSave,
  onRevertToOriginal,
  onCancel,
}: {
  image: HTMLImageElement;
  imageDataUrl: string;
  state: AnnotationState;
  setState: (update: (previous: AnnotationState | null) => AnnotationState | null) => void;
  canRevertToOriginal: boolean;
  onSave: (result: ImageAnnotatorSaveResult) => Promise<void>;
  onRevertToOriginal?: () => Promise<void>;
  onCancel: () => void;
}) {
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
  const [error, setError] = useState<{ title: string; message: string } | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [layoutTick, setLayoutTick] = useState(0);

  const doc = state.doc;
  const bounds = useMemo(() => outputBounds(doc), [doc]);
  const cropping = tool === "crop";
  // While cropping the whole image shows, so the crop can grow back out.
  const view: AnnotationRect = cropping ? { x: 0, y: 0, width: doc.width, height: doc.height } : bounds;
  const measure = useMemo<TextMeasure>(() => browserTextMeasure(), []);
  const hasBlur = doc.marks.some((mark) => mark.kind === "blur") || tool === "blur";
  const docWidth = doc.width;
  const docHeight = doc.height;
  const mosaicUrl = useMemo(
    () => (hasBlur ? createMosaicDataUrl(image, { width: docWidth, height: docHeight }) : null),
    [hasBlur, image, docWidth, docHeight],
  );
  const dirty = canUndo(state) || hasEdits(doc);

  // Focus lands on the annotator so its shortcuts work straight away.
  useEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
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
    const draft = textDraftRef.current;
    if (!draft) return;
    setTextDraft(null);
    const mark = textMarkFromDraft(draft);
    if (mark) setState((previous) => (previous ? addMark(previous, mark) : previous));
  }, [setState, setTextDraft]);

  const cancelText = useCallback(() => setTextDraft(null), [setTextDraft]);

  // ---- tools ----

  const setTool = useCallback((next: AnnotationTool) => {
    if (textDraft) commitText();
    setToolState((current) => {
      if (current !== "crop") lastDrawingToolRef.current = current;
      return next;
    });
    if (next === "crop") setCropDraft(doc.crop ?? { x: 0, y: 0, width: doc.width, height: doc.height });
    else setCropDraft(null);
    setConfirmDiscard(false);
  }, [commitText, doc.crop, doc.width, doc.height, textDraft]);


  const leaveCrop = useCallback(() => {
    setCropDraft(null);
    setToolState(lastDrawingToolRef.current === "crop" ? "pen" : lastDrawingToolRef.current);
  }, []);

  const applyCrop = () => {
    if (cropDraft) setState((previous) => (previous ? setCrop(previous, cropDraft) : previous));
    leaveCrop();
    focusRoot();
  };

  const resetCrop = () => {
    setState((previous) => (previous ? setCrop(previous, null) : previous));
    setCropDraft({ x: 0, y: 0, width: doc.width, height: doc.height });
    focusRoot();
  };

  const doUndo = () => {
    if (textDraft) cancelText();
    setState((previous) => (previous ? undo(previous) : previous));
  };
  const doRedo = () => setState((previous) => (previous ? redo(previous) : previous));
  const doClear = () => setState((previous) => (previous ? clearMarks(previous) : previous));

  // ---- save / revert / cancel ----

  const save = async () => {
    if (busy) return;
    let current = state;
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
    setBusy("saving");
    setError(null);
    try {
      const result = await flattenAnnotationsToPng(image, current);
      await onSave(result);
    } catch (saveError) {
      setError({ title: "Couldn't save the markup", message: plainErrorText(saveError, "The marked-up image couldn't be saved.") });
      setBusy(null);
      return;
    }
    setBusy(null);
  };

  const revert = async () => {
    if (busy || !onRevertToOriginal) return;
    setBusy("reverting");
    setError(null);
    try {
      await onRevertToOriginal();
    } catch (revertError) {
      setError({ title: "Couldn't restore the original", message: plainErrorText(revertError, "The original image couldn't be restored.") });
      setBusy(null);
      return;
    }
    setBusy(null);
  };

  const requestCancel = () => {
    if (busy) return;
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    onCancel();
  };

  // ---- keyboard ----

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (isTypingTarget(event.target)) return;
    const mod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (gestureRef.current) {
        cancelGesture();
        return;
      }
      if (confirmDiscard) {
        onCancel();
        return;
      }
      if (cropping) {
        leaveCrop();
        return;
      }
      requestCancel();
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
    head.setAttribute("stroke-width", String(Math.max(1, gesture.size * 0.5)));
    if (gesture.tool === "arrow") {
      const geometry = arrowGeometry(gesture.anchor, gesture.current, gesture.size, bounds);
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
    const hit = hitTestMarks(candidates, point, ERASER_SCREEN_TOLERANCE / m.scale, bounds, measure);
    if (!hit) return;
    gesture.ids.add(hit.id);
    if (svgRef.current) findMarkNode(svgRef.current, hit.id)?.setAttribute("opacity", "0.2");
  };

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 || busy) return;
    const m = mapping();
    const raw = toNatural(event.clientX, event.clientY, m);
    const point = clampPoint(raw, cropping ? view : bounds);
    setConfirmDiscard(false);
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
      });
      return;
    }
    if (textDraft) commitText();
    focusRoot();

    if (tool === "callout") {
      const size = strokeWidthFor(strokePreset, bounds);
      setState((previous) => previous
        ? addMark(previous, {
            id: createMarkId(),
            kind: "callout",
            at: point,
            number: nextCalloutNumber(previous.doc),
            radius: calloutRadiusForStroke(size, bounds),
            color,
            size,
          })
        : previous);
      return;
    }

    event.currentTarget.setPointerCapture?.(event.pointerId);
    const size = strokeWidthFor(strokePreset, bounds);
    if (tool === "pen" || tool === "highlighter") {
      const gesture: Gesture = { kind: "stroke", tool, points: [point], size, color };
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
      gestureRef.current = { kind: "shape", tool, anchor: point, current: point, size, color };
      return;
    }
    if (tool === "eraser") {
      const gesture: Gesture = { kind: "erase", ids: new Set() };
      gestureRef.current = gesture;
      eraseAt(gesture, raw, m);
      return;
    }
    if (tool === "crop") {
      const start = cropDraft ?? { x: 0, y: 0, width: doc.width, height: doc.height };
      const handle = cropHandleAt(start, raw, CROP_HANDLE_SCREEN_PX / m.scale);
      gestureRef.current = { kind: "crop", handle: handle ?? "new", origin: point, start };
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const gesture = gestureRef.current;
    if (!gesture) return;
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
    if (!gesture) return;
    gestureRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    const m = mapping();
    clearDraft();
    if (gesture.kind === "stroke") {
      setState((previous) => previous
        ? addMark(previous, { id: createMarkId(), kind: gesture.tool, points: gesture.points, color: gesture.color, size: gesture.size })
        : previous);
      return;
    }
    if (gesture.kind === "shape") {
      const minimum = MIN_SHAPE_SCREEN_PX / m.scale;
      if (gesture.tool === "arrow") {
        if (Math.hypot(gesture.current.x - gesture.anchor.x, gesture.current.y - gesture.anchor.y) < minimum * 2) return;
        setState((previous) => previous
          ? addMark(previous, { id: createMarkId(), kind: "arrow", from: gesture.anchor, to: gesture.current, color: gesture.color, size: gesture.size })
          : previous);
        return;
      }
      const rect = rectFromPoints(gesture.anchor, gesture.current);
      if (rect.width < minimum || rect.height < minimum) return;
      setState((previous) => previous
        ? addMark(previous, { id: createMarkId(), kind: gesture.tool as "rectangle" | "ellipse" | "blur", rect, color: gesture.color, size: gesture.size })
        : previous);
      return;
    }
    if (gesture.kind === "erase") {
      if (gesture.ids.size > 0) setState((previous) => (previous ? eraseMarks(previous, gesture.ids) : previous));
      return;
    }
    if (gesture.kind === "crop") {
      setCropDraft((draft) => {
        if (!draft) return draft;
        // A click without a drag keeps the old rect instead of a sliver.
        if (gesture.handle === "new" && (draft.width < MIN_SHAPE_SCREEN_PX / m.scale || draft.height < MIN_SHAPE_SCREEN_PX / m.scale)) return gesture.start;
        return normalizeCrop(draft, doc);
      });
    }
  };

  const handlePointerCancel = () => cancelGesture();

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
    const left = m.left - stageRect.left + (textDraft.at.x - view.x) * m.scale;
    const top = m.top - stageRect.top + (textDraft.at.y - view.y) * m.scale - fontPx * 0.65;
    const maxWidth = Math.max(80, m.left - stageRect.left + (bounds.x + bounds.width - view.x) * m.scale - left - 4);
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
          {ANNOTATION_COLORS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="radio"
              aria-checked={color === entry.value}
              aria-label={entry.label}
              title={entry.label}
              className={cn(
                "h-4 w-4 shrink-0 rounded-full border transition-shadow",
                color === entry.value
                  ? "border-fg/70 shadow-[0_0_0_2px_color-mix(in_srgb,var(--color-fg)_35%,transparent)]"
                  : "border-fg/20 hover:border-fg/45",
              )}
              style={{ background: entry.value }}
              onClick={() => {
                setColor(entry.value);
                focusRoot();
              }}
            />
          ))}
        </div>
        <div className="kit-seg" role="radiogroup" aria-label="Stroke">
          {ANNOTATION_STROKE_PRESETS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="radio"
              aria-checked={strokePreset === entry.id}
              aria-label={`${entry.label} stroke`}
              title={`${entry.label} stroke`}
              className="inline-grid place-items-center"
              style={{ width: 26, padding: 0 }}
              onClick={() => {
                setStrokePreset(entry.id);
                focusRoot();
              }}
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
          <button type="button" className="kit-btn kit-btn-ghost" data-size="sm" disabled={Boolean(busy)} onClick={requestCancel}>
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
      {confirmDiscard ? (
        <div className="shrink-0 px-2 pt-2">
          <Banner
            layout="inline"
            model={{
              id: "annotator-discard",
              tone: "warning",
              title: "Discard your markup?",
              detail: "The image stays as it was. Press Esc again to discard.",
              actions: [
                { label: "Discard", onClick: onCancel },
                { label: "Keep editing", variant: "secondary", onClick: () => { setConfirmDiscard(false); focusRoot(); } },
              ],
            }}
          />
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
          onLostPointerCapture={() => {
            if (gestureRef.current) cancelGesture();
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
              bounds={bounds}
              measure={measure}
              mosaicUrl={mosaicUrl}
              doc={doc}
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
              minWidth: 80,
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
              if (event.key === "Escape") {
                event.preventDefault();
                commitText();
                focusRoot();
                return;
              }
              if (event.key === "Enter" && !event.shiftKey) {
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

function findMarkNode(svg: SVGSVGElement, id: string): Element | null {
  for (const node of svg.querySelectorAll("[data-mark-id]")) if (node.getAttribute("data-mark-id") === id) return node;
  return null;
}

function textMarkFromDraft(draft: TextDraft): AnnotationMark | null {
  const text = draft.value.replace(/\s+$/, "");
  if (!text.trim()) return null;
  return { id: createMarkId(), kind: "text", at: draft.at, text, fontSize: draft.fontSize, color: draft.color, size: 0 };
}

function cursorFor(tool: AnnotationTool): string {
  switch (tool) {
    case "text":
      return "text";
    case "eraser":
      return "cell";
    default:
      return "crosshair";
  }
}

function cropHandleAt(rect: AnnotationRect, point: AnnotationPoint, tolerance: number): CropHandle | null {
  const left = Math.abs(point.x - rect.x) <= tolerance;
  const right = Math.abs(point.x - (rect.x + rect.width)) <= tolerance;
  const top = Math.abs(point.y - rect.y) <= tolerance;
  const bottom = Math.abs(point.y - (rect.y + rect.height)) <= tolerance;
  const withinX = point.x >= rect.x - tolerance && point.x <= rect.x + rect.width + tolerance;
  const withinY = point.y >= rect.y - tolerance && point.y <= rect.y + rect.height + tolerance;
  if (!withinX || !withinY) return null;
  const vertical = top ? "n" : bottom ? "s" : "";
  const horizontal = left ? "w" : right ? "e" : "";
  const handle = `${vertical}${horizontal}`;
  if (handle) return handle as CropHandle;
  return "move";
}

const CropOverlay = memo(function CropOverlay({
  rect,
  doc,
  handleSize,
}: {
  rect: AnnotationRect;
  doc: AnnotationDocument;
  handleSize: number;
}) {
  const stroke = Math.max(1, handleSize / 6);
  const corners: Array<{ id: CropHandle; x: number; y: number }> = [
    { id: "nw", x: rect.x, y: rect.y },
    { id: "ne", x: rect.x + rect.width, y: rect.y },
    { id: "sw", x: rect.x, y: rect.y + rect.height },
    { id: "se", x: rect.x + rect.width, y: rect.y + rect.height },
    { id: "n", x: rect.x + rect.width / 2, y: rect.y },
    { id: "s", x: rect.x + rect.width / 2, y: rect.y + rect.height },
    { id: "w", x: rect.x, y: rect.y + rect.height / 2 },
    { id: "e", x: rect.x + rect.width, y: rect.y + rect.height / 2 },
  ];
  return (
    <g pointerEvents="none" data-testid="annotator-crop-overlay">
      <path
        d={`M0 0H${doc.width}V${doc.height}H0Z M${rect.x} ${rect.y}V${rect.y + rect.height}H${rect.x + rect.width}V${rect.y}Z`}
        fill="rgba(0,0,0,0.55)"
        fillRule="evenodd"
      />
      <rect x={rect.x} y={rect.y} width={rect.width} height={rect.height} fill="none" stroke="white" strokeWidth={stroke} />
      {[1, 2].map((i) => (
        <g key={i} stroke="rgba(255,255,255,0.35)" strokeWidth={stroke * 0.6}>
          <line x1={rect.x + (rect.width * i) / 3} y1={rect.y} x2={rect.x + (rect.width * i) / 3} y2={rect.y + rect.height} />
          <line x1={rect.x} y1={rect.y + (rect.height * i) / 3} x2={rect.x + rect.width} y2={rect.y + (rect.height * i) / 3} />
        </g>
      ))}
      {corners.map((corner) => (
        <rect
          key={corner.id}
          x={corner.x - handleSize / 2}
          y={corner.y - handleSize / 2}
          width={handleSize}
          height={handleSize}
          rx={handleSize / 4}
          fill="white"
          stroke="rgba(0,0,0,0.6)"
          strokeWidth={stroke * 0.6}
        />
      ))}
    </g>
  );
});

const MarksLayer = memo(function MarksLayer({
  marks,
  bounds,
  measure,
  mosaicUrl,
  doc,
  instanceId,
}: {
  marks: readonly AnnotationMark[];
  bounds: AnnotationRect;
  measure: TextMeasure;
  mosaicUrl: string | null;
  doc: AnnotationDocument;
  instanceId: string;
}) {
  const block = mosaicBlockSize(doc);
  return (
    <>
      {marks.map((mark) => (
        <MarkShape
          key={mark.id}
          mark={mark}
          bounds={bounds}
          measure={measure}
          mosaicUrl={mosaicUrl}
          block={block}
          doc={doc}
          instanceId={instanceId}
        />
      ))}
    </>
  );
});

function MarkShape({
  mark,
  bounds,
  measure,
  mosaicUrl,
  block,
  doc,
  instanceId,
}: {
  mark: AnnotationMark;
  bounds: AnnotationRect;
  measure: TextMeasure;
  mosaicUrl: string | null;
  block: number;
  doc: AnnotationDocument;
  instanceId: string;
}) {
  switch (mark.kind) {
    case "pen":
    case "highlighter":
      return (
        <path
          data-mark-id={mark.id}
          d={smoothStrokePath(mark.points)}
          fill="none"
          stroke={mark.color}
          strokeWidth={mark.kind === "highlighter" ? highlighterWidth(mark.size) : mark.size}
          strokeOpacity={mark.kind === "highlighter" ? HIGHLIGHTER_OPACITY : undefined}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
    case "arrow": {
      const geometry = arrowGeometry(mark.from, mark.to, mark.size, bounds);
      return (
        <g data-mark-id={mark.id} stroke={mark.color} strokeLinecap="round" strokeLinejoin="round">
          <path d={geometry.shaft} fill="none" strokeWidth={mark.size} />
          <path d={geometry.head} fill={mark.color} strokeWidth={Math.max(1, mark.size * 0.5)} />
        </g>
      );
    }
    case "rectangle":
      return (
        <path data-mark-id={mark.id} d={rectanglePath(mark.rect, mark.size)} fill="none" stroke={mark.color} strokeWidth={mark.size} strokeLinejoin="round" />
      );
    case "ellipse":
      return <path data-mark-id={mark.id} d={ellipsePath(mark.rect)} fill="none" stroke={mark.color} strokeWidth={mark.size} />;
    case "blur": {
      const clipId = `${instanceId}-blur-${mark.id}`;
      const { rect } = mark;
      if (!mosaicUrl) {
        return <rect data-mark-id={mark.id} x={rect.x} y={rect.y} width={rect.width} height={rect.height} fill="rgba(60,60,64,0.96)" />;
      }
      const cols = Math.ceil(doc.width / block);
      const rows = Math.ceil(doc.height / block);
      return (
        <g data-mark-id={mark.id}>
          <clipPath id={clipId}>
            <rect x={rect.x} y={rect.y} width={rect.width} height={rect.height} />
          </clipPath>
          <image
            href={mosaicUrl}
            x={0}
            y={0}
            width={cols * block}
            height={rows * block}
            preserveAspectRatio="none"
            clipPath={`url(#${clipId})`}
            style={{ imageRendering: "pixelated" }}
          />
        </g>
      );
    }
    case "text": {
      const layout = layoutTextLabel(mark, bounds, measure);
      return (
        <text
          data-mark-id={mark.id}
          x={layout.x}
          y={layout.y}
          fill={mark.color}
          stroke={contrastColor(mark.color)}
          strokeWidth={layout.outline * 2}
          strokeLinejoin="round"
          paintOrder="stroke"
          style={{ font: annotationFont(mark.fontSize), whiteSpace: "pre" }}
        >
          {layout.lines.map((line, index) => (
            <tspan key={index} x={layout.x} y={layout.y + index * layout.lineHeight}>
              {line || " "}
            </tspan>
          ))}
        </text>
      );
    }
    case "callout": {
      const center = calloutCenter(mark, bounds);
      const label = String(mark.number);
      const fontSize = mark.radius * (label.length > 1 ? 1.0 : 1.2);
      const textColor = contrastColor(mark.color);
      return (
        <g data-mark-id={mark.id}>
          <circle
            cx={center.x}
            cy={center.y}
            r={mark.radius}
            fill={mark.color}
            stroke={textColor === "#FFFFFF" ? "rgba(255,255,255,0.92)" : "rgba(17,17,17,0.85)"}
            strokeWidth={Math.max(1.5, mark.radius * 0.14)}
          />
          <text
            x={center.x}
            y={center.y + fontSize * 0.04}
            fill={textColor}
            textAnchor="middle"
            dominantBaseline="central"
            style={{ font: annotationFont(fontSize) }}
          >
            {label}
          </text>
        </g>
      );
    }
  }
}
