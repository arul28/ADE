/**
 * The SVG layers of the image annotator: the marks and the crop overlay, plus
 * the small pointer helpers the canvas uses. Imported only by
 * `ImageAnnotator.tsx`, so it stays inside the annotator's lazy chunk.
 *
 * Every mark draws from the engine's shared geometry (`arrowGeometry`,
 * `calloutGeometry`, `layoutTextLabel`, the path builders, `createRedactionPreview`),
 * the same functions `flattenAnnotationsToPng` (`imageAnnotationRaster.ts`)
 * draws the PNG with.
 */
import { memo } from "react";
import {
  HIGHLIGHTER_OPACITY,
  annotationFont,
  arrowGeometry,
  arrowHeadStrokeWidth,
  calloutGeometry,
  contrastColor,
  ellipsePath,
  highlighterWidth,
  layoutTextLabel,
  markLayoutBounds,
  rectanglePath,
  smoothStrokePath,
  type AnnotationDocument,
  type AnnotationMark,
  type AnnotationPoint,
  type AnnotationRect,
  type AnnotationTool,
  type BoxMark,
  type CropHandle,
  type TextMeasure,
} from "./imageAnnotationEngine";
import type { RedactionPreview } from "./imageAnnotationRaster";

type RedactionPreviewFor = (mark: BoxMark) => RedactionPreview | null;

export function findMarkNode(svg: SVGSVGElement, id: string): Element | null {
  for (const node of svg.querySelectorAll("[data-mark-id]")) if (node.getAttribute("data-mark-id") === id) return node;
  return null;
}

export function cursorFor(tool: AnnotationTool): string {
  switch (tool) {
    case "text":
      return "text";
    case "eraser":
      return "cell";
    default:
      return "crosshair";
  }
}

export function cropHandleAt(rect: AnnotationRect, point: AnnotationPoint, tolerance: number): CropHandle | null {
  const toLeft = Math.abs(point.x - rect.x);
  const toRight = Math.abs(point.x - (rect.x + rect.width));
  const toTop = Math.abs(point.y - rect.y);
  const toBottom = Math.abs(point.y - (rect.y + rect.height));
  // On a crop smaller than twice the tolerance both edges of an axis are in
  // reach; the nearer one wins, so the east/south edge stays draggable.
  const left = toLeft <= tolerance && toLeft <= toRight;
  const right = toRight <= tolerance && !left;
  const top = toTop <= tolerance && toTop <= toBottom;
  const bottom = toBottom <= tolerance && !top;
  const withinX = point.x >= rect.x - tolerance && point.x <= rect.x + rect.width + tolerance;
  const withinY = point.y >= rect.y - tolerance && point.y <= rect.y + rect.height + tolerance;
  if (!withinX || !withinY) return null;
  const vertical = top ? "n" : bottom ? "s" : "";
  const horizontal = left ? "w" : right ? "e" : "";
  const handle = `${vertical}${horizontal}`;
  if (handle) return handle as CropHandle;
  return "move";
}

export const CropOverlay = memo(function CropOverlay({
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

export const MarksLayer = memo(function MarksLayer({
  marks,
  bounds,
  measure,
  redactionFor,
  instanceId,
}: {
  marks: readonly AnnotationMark[];
  bounds: AnnotationRect;
  measure: TextMeasure;
  redactionFor: RedactionPreviewFor;
  instanceId: string;
}) {
  return (
    <>
      {marks.map((mark) => (
        <MarkShape
          key={mark.id}
          mark={mark}
          bounds={bounds}
          measure={measure}
          redactionFor={redactionFor}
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
  redactionFor,
  instanceId,
}: {
  mark: AnnotationMark;
  bounds: AnnotationRect;
  measure: TextMeasure;
  redactionFor: RedactionPreviewFor;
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
          <path d={geometry.head} fill={mark.color} strokeWidth={arrowHeadStrokeWidth(mark.size)} />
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
      const preview = redactionFor(mark);
      if (!preview) {
        return <rect data-mark-id={mark.id} x={rect.x} y={rect.y} width={rect.width} height={rect.height} fill="rgb(38,42,48)" />;
      }
      return (
        <g data-mark-id={mark.id}>
          <clipPath id={clipId}>
            <rect x={rect.x} y={rect.y} width={rect.width} height={rect.height} />
          </clipPath>
          <image
            href={preview.href}
            x={preview.x}
            y={preview.y}
            width={preview.width}
            height={preview.height}
            preserveAspectRatio="none"
            clipPath={`url(#${clipId})`}
            style={{ imageRendering: "pixelated" }}
          />
        </g>
      );
    }
    case "text": {
      const layout = layoutTextLabel(mark, markLayoutBounds(mark, bounds), measure);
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
      const badge = calloutGeometry(mark, markLayoutBounds(mark, bounds));
      return (
        <g data-mark-id={mark.id}>
          <circle
            cx={badge.center.x}
            cy={badge.center.y}
            r={mark.radius}
            fill={mark.color}
            stroke={badge.ringColor}
            strokeWidth={badge.ringWidth}
          />
          <text
            x={badge.center.x}
            y={badge.textY}
            fill={badge.textColor}
            textAnchor="middle"
            dominantBaseline="central"
            style={{ font: annotationFont(badge.fontSize) }}
          >
            {badge.label}
          </text>
        </g>
      );
    }
  }
}
