import React, { useEffect, useRef, useState } from "react";
import { ArrowCounterClockwise, ArrowSquareOut, Cube, Pause, Play } from "@phosphor-icons/react";
import { COLORS } from "../../../lanes/laneDesignTokens";
import { revealLabel } from "../../../../lib/platform";
import { isWebClientMode } from "../../../../lib/webClientMode";
import { plainErrorText } from "../../../../lib/plainError";
import { base64ToBytes } from "../../../../lib/base64";
import { formatBytes } from "../../../../../shared/formatting";
import { BRAND } from "../../../../../shared/brand";
import { runPathActionHere } from "../../pathOnThisComputer";
import { streamFileBytes } from "../streamBytes";
import { extensionOf } from "../viewerRegistry";
import type { PinnedFilesApi } from "../pinnedFilesApi";
import type { ViewerProps } from "./types";
import { model3dFormat, mountModel3d, type GltfResources, type Model3dStage, type Model3dStats } from "./model3dScene";

const MAX_MODEL_BYTES = 200 * 1024 * 1024;
const MAX_GLTF_RESOURCE_BYTES = 200 * 1024 * 1024;

type State =
  | { status: "loading" }
  | { status: "ready"; stats: Model3dStats }
  | { status: "error"; message: string };

/** `a/b/model.gltf` + `../tex/x.png` → `a/tex/x.png`; null when it leaves the workspace. */
function resolveRelative(fromFile: string, uri: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(uri);
  } catch {
    decoded = uri;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(decoded) || decoded.startsWith("/")) return null;
  const parts = fromFile.split("/").slice(0, -1);
  for (const part of decoded.split(/[\\/]+/)) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return parts.join("/");
}

function dataUriBytes(uri: string): ArrayBuffer | null {
  const match = /^data:[^,]*?(;base64)?,(.*)$/s.exec(uri);
  if (!match) return null;
  const bytes = match[1] ? base64ToBytes(match[2] ?? "") : new TextEncoder().encode(decodeURIComponent(match[2] ?? ""));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/**
 * A `.gltf` names its buffers and textures as files beside it. Read them now,
 * through the same pinned API, so the loader never has to fetch.
 */
async function readGltfResources(
  json: unknown,
  files: PinnedFilesApi,
  workspaceId: string,
  path: string,
  isCancelled: () => boolean,
  blobUrls: string[],
): Promise<GltfResources> {
  const buffers = new Map<string, ArrayBuffer>();
  const images = new Map<string, string>();
  const record = json && typeof json === "object" ? json as { buffers?: Array<{ uri?: unknown }>; images?: Array<{ uri?: unknown; mimeType?: unknown }> } : {};
  let total = 0;
  const read = async (uri: string): Promise<Uint8Array<ArrayBuffer>> => {
    const target = resolveRelative(path, uri);
    if (!target) throw new Error(`The model names a file outside its folder (${uri}).`);
    const bytes = await streamFileBytes(files, workspaceId, target, { isCancelled, maxBytes: MAX_GLTF_RESOURCE_BYTES - total });
    total += bytes.byteLength;
    return bytes;
  };
  for (const buffer of record.buffers ?? []) {
    const uri = typeof buffer?.uri === "string" ? buffer.uri : null;
    if (!uri || buffers.has(uri)) continue;
    const inline = uri.startsWith("data:") ? dataUriBytes(uri) : null;
    buffers.set(uri, inline ?? (await read(uri)).buffer);
    if (isCancelled()) return { buffers, images };
  }
  for (const image of record.images ?? []) {
    const uri = typeof image?.uri === "string" ? image.uri : null;
    // A `data:` image loads as it is (img-src allows it); one in a buffer view is the loader's own blob.
    if (!uri || uri.startsWith("data:") || images.has(uri)) continue;
    try {
      const bytes = await read(uri);
      const type = typeof image.mimeType === "string" ? image.mimeType : undefined;
      const url = URL.createObjectURL(new Blob([bytes], type ? { type } : {}));
      blobUrls.push(url);
      images.set(uri, url);
    } catch {
      // A missing texture leaves that surface untextured, not the model unshown.
    }
    if (isCancelled()) return { buffers, images };
  }
  return { buffers, images };
}

/**
 * GLB, glTF, FBX, USDZ/USD, OBJ and STL, drawn with three.js
 * (`model3dScene.ts`). Drag to orbit, scroll to zoom, right-drag to pan.
 */
export function Model3dViewer({ files, workspaceId, rootPath, pathPin, tab, content }: ViewerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageRef = useRef<Model3dStage | null>(null);
  const [state, setState] = useState<State>({ status: "loading" });
  const [playing, setPlaying] = useState(false);
  const ext = extensionOf(tab.path);
  const format = model3dFormat(ext);

  useEffect(() => {
    let cancelled = false;
    const blobUrls: string[] = [];
    setState({ status: "loading" });
    setPlaying(false);
    if (!format) {
      setState({ status: "error", message: `${BRAND.NAME} can't draw .${ext} models.` });
      return undefined;
    }
    if (content.size > MAX_MODEL_BYTES) {
      setState({ status: "error", message: `This model is too large to open here (${formatBytes(content.size)}).` });
      return undefined;
    }
    (async () => {
      const isCancelled = () => cancelled;
      const bytes = await streamFileBytes(files, workspaceId, tab.path, { isCancelled, maxBytes: MAX_MODEL_BYTES });
      if (cancelled) return;
      const resources = format === "gltf"
        ? await readGltfResources(JSON.parse(new TextDecoder().decode(bytes)), files, workspaceId, tab.path, isCancelled, blobUrls)
        : null;
      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (cancelled || !canvas || !container) return;
      const stage = await mountModel3d({ canvas, container, format, bytes: bytes.buffer, resources });
      if (cancelled) {
        stage.dispose();
        return;
      }
      stageRef.current = stage;
      setState({ status: "ready", stats: stage.stats });
    })().catch((error: unknown) => {
      if (cancelled) return;
      const text = plainErrorText(error, `${BRAND.NAME} couldn't open the model.`);
      // Draco and meshopt need a WebAssembly decoder this window does not load.
      const compressed = /draco|meshopt/i.test(text);
      setState({
        status: "error",
        message: compressed
          ? "This model is compressed (Draco or meshopt), which this viewer can't decode yet. Open it in your system's 3D viewer."
          : text,
      });
    });
    return () => {
      cancelled = true;
      stageRef.current?.dispose();
      stageRef.current = null;
      for (const url of blobUrls) URL.revokeObjectURL(url);
    };
  }, [files, workspaceId, tab.path, content.size, format, ext]);

  const openExternally = (target: "finder" | "default") => {
    runPathActionHere(
      pathPin,
      () => window.ade.app.openPathInEditor({ rootPath, relativePath: tab.path, target }, pathPin),
      { failTitle: target === "finder" ? `Could not reveal "${tab.title}"` : `Could not open "${tab.title}"` },
    );
  };

  const togglePlaying = () => {
    const next = !playing;
    stageRef.current?.setPlaying(next);
    setPlaying(next);
  };

  const stats = state.status === "ready" ? state.stats : null;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-xs" style={{ borderColor: COLORS.border }}>
        <Cube size={15} color={COLORS.accent} />
        <span className="font-mono uppercase tracking-wide" style={{ color: COLORS.textMuted }}>{ext}</span>
        {stats ? (
          <span style={{ color: COLORS.textDim }}>
            {stats.triangles.toLocaleString()} triangles · {stats.meshes} {stats.meshes === 1 ? "mesh" : "meshes"}
          </span>
        ) : null}
        <span className="ml-auto" style={{ color: COLORS.textDim }}>{formatBytes(content.size)}</span>
        {stats && stats.animations > 0 ? (
          <button
            type="button"
            onClick={togglePlaying}
            title={playing ? "Pause animation" : "Play animation"}
            aria-label={playing ? "Pause animation" : "Play animation"}
            className="rounded p-1 hover:bg-fg/5"
            style={{ color: COLORS.textMuted }}
          >
            {playing ? <Pause size={14} /> : <Play size={14} />}
          </button>
        ) : null}
        {stats ? (
          <button
            type="button"
            onClick={() => stageRef.current?.resetView()}
            title="Reset view"
            aria-label="Reset view"
            className="rounded p-1 hover:bg-fg/5"
            style={{ color: COLORS.textMuted }}
          >
            <ArrowCounterClockwise size={14} />
          </button>
        ) : null}
        {isWebClientMode() ? null : (
          <button type="button" onClick={() => openExternally("finder")} title={revealLabel} aria-label={revealLabel} className="rounded p-1 hover:bg-fg/5" style={{ color: COLORS.textMuted }}>
            <ArrowSquareOut size={14} />
          </button>
        )}
      </div>
      <div
        ref={containerRef}
        className="relative min-h-0 flex-1"
        style={{ background: "radial-gradient(ellipse at 50% 40%, color-mix(in srgb, var(--color-fg) 7%, transparent), transparent 70%)" }}
      >
        <canvas
          ref={canvasRef}
          className="block h-full w-full touch-none"
          style={{ visibility: state.status === "ready" ? "visible" : "hidden", cursor: "grab" }}
          aria-label={`3D view of ${tab.title}`}
        />
        {state.status !== "ready" ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-8 text-center">
            <Cube size={40} color={COLORS.textDim} weight="thin" />
            <div className="max-w-md text-sm" style={{ color: state.status === "error" ? COLORS.textMuted : COLORS.textDim }}>
              {state.status === "loading" ? `Loading ${tab.title}…` : state.message}
            </div>
            {state.status === "error" && !isWebClientMode() ? (
              <button
                type="button"
                onClick={() => openExternally("default")}
                className="mt-1 inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs"
                style={{ border: `1px solid ${COLORS.border}`, color: COLORS.textPrimary }}
              >
                <ArrowSquareOut size={14} /> Open in system viewer
              </button>
            ) : null}
          </div>
        ) : (
          <div className="pointer-events-none absolute bottom-2 left-3 text-[10px]" style={{ color: COLORS.textDim }}>
            Drag to orbit · scroll to zoom · right-drag to pan
          </div>
        )}
      </div>
    </div>
  );
}
