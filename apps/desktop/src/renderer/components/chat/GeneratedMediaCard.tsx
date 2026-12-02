import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { Cube, FileImage, FilmStrip, Image as ImageIcon, Play, XCircle } from "@phosphor-icons/react";
import type { AgentChatEvent, GeneratedMediaKind } from "../../../shared/types";
import { inlineBase64ImageDataUrl } from "../../../shared/codexImageGeneration";
import { generatedMediaNoun } from "../../../shared/generatedMedia";
import { basenameCrossPlatform } from "../../../shared/pathDisplay";
import { readAttachmentImageDataUrl } from "../../lib/attachmentImage";
import { MediaLightbox } from "../ui/MediaLightbox";
import { cn } from "../ui/cn";
import { ChatStatusGlyph } from "./chatStatusVisuals";
import { chatRunsOnThisComputer, useChatRuntimeScope } from "./ChatRuntimeScope";
import { useChatImageReader } from "./agentChatApi";

/**
 * The Files viewer platform (and, for a model, three.js behind it) loads on
 * the first click, never with the transcript.
 */
const ChatAttachmentPreviewModal = lazy(() => import("./ChatAttachmentPreviewModal")
  .then((module) => ({ default: module.ChatAttachmentPreviewModal })));

type MediaEvent = Extract<AgentChatEvent, { type: "generated_media" | "codex_image_generation" }>;

/** One card's worth of media, whichever event carried it. */
type MediaView = {
  kind: GeneratedMediaKind;
  status: "running" | "completed" | "failed";
  prompt: string;
  /** Files on the chat's machine; the first is the media itself. */
  paths: string[];
  posterPath: string | null;
  /** An http(s) or data URL to show as it is. */
  inlineSrc: string | null;
  background: boolean;
  error: string | null;
  revisedPrompt: string | null;
  inputImagePaths: string[];
  /** Codex kept the image in the OpenAI account and saved no file. */
  storedOnlyInAccount: boolean;
  itemId: string;
};

function isHttpOrDataUrl(value: string | null | undefined): value is string {
  return Boolean(value && /^(https?:\/\/|data:)/i.test(value));
}

// Codex sometimes names a saved file as a file:// URL; the readers want a path.
function stripFileUrlPrefix(value: string | null): string | null {
  if (!value || !/^file:\/\//i.test(value)) return value;
  const raw = value.replace(/^file:\/\//i, "");
  try {
    return decodeURIComponent(raw).replace(/^\/([a-z]:[\\/])/i, "$1");
  } catch {
    return raw.replace(/^\/([a-z]:[\\/])/i, "$1");
  }
}

function viewOf(event: MediaEvent): MediaView {
  if (event.type === "generated_media") {
    return {
      kind: event.mediaKind,
      status: event.status,
      prompt: (event.prompt ?? "").trim(),
      paths: event.paths ?? [],
      posterPath: event.posterPath ?? null,
      inlineSrc: isHttpOrDataUrl(event.url) ? event.url : null,
      background: Boolean(event.jobId),
      error: event.error?.trim() || null,
      revisedPrompt: null,
      inputImagePaths: [],
      storedOnlyInAccount: false,
      itemId: event.itemId,
    };
  }
  const result = event.result ?? null;
  const inline = isHttpOrDataUrl(result) ? result : inlineBase64ImageDataUrl(result);
  const saved = stripFileUrlPrefix(event.savedPath ?? (!inline ? result : null));
  const prompt = (event.prompt ?? "").trim();
  const revised = (event.revisedPrompt ?? "").trim();
  return {
    kind: "image",
    status: event.status,
    prompt: prompt || revised,
    paths: saved ? [saved] : [],
    posterPath: null,
    inlineSrc: inline,
    background: false,
    error: null,
    revisedPrompt: revised && revised !== prompt ? revised : null,
    inputImagePaths: event.inputImagePaths ?? [],
    storedOnlyInAccount: !inline && !saved && Boolean(event.fileId) && event.status !== "failed",
    itemId: event.itemId,
  };
}

const KIND_ICON = { image: ImageIcon, video: FilmStrip, model: Cube } as const;

function headline(view: MediaView): string {
  const noun = generatedMediaNoun(view.kind);
  if (view.status === "failed") return `${noun[0]!.toUpperCase()}${noun.slice(1)} generation failed`;
  if (view.status === "running") return `Generating ${view.kind === "image" ? "image" : noun}`;
  return `${noun[0]!.toUpperCase()}${noun.slice(1)} generated`;
}

/**
 * An image the card can draw without a viewer: the inline URL, or a picture
 * read from the chat's machine by its pin (the route chat attachments use).
 */
function useThumbnail(view: MediaView): { src: string | null; failed: boolean } {
  const { pin } = useChatRuntimeScope();
  const pinRef = useRef(pin);
  pinRef.current = pin;
  const reader = useChatImageReader();
  const readerRef = useRef(reader);
  readerRef.current = reader;
  const path = view.inlineSrc ? null : view.kind === "image" ? view.paths[0] ?? null : view.posterPath;
  const [read, setRead] = useState<{ path: string; src: string | null } | null>(null);
  useEffect(() => {
    if (!path || view.status !== "completed") return undefined;
    let cancelled = false;
    readAttachmentImageDataUrl(path, pinRef.current, { version: view.itemId, reader: readerRef.current })
      .then(({ dataUrl }) => {
        if (!cancelled) setRead({ path, src: dataUrl || null });
      })
      .catch(() => {
        if (!cancelled) setRead({ path, src: null });
      });
    return () => {
      cancelled = true;
    };
  }, [path, pin?.key, view.itemId, view.status]);
  if (view.inlineSrc && view.kind === "image") return { src: view.inlineSrc, failed: false };
  if (!path || read?.path !== path) return { src: null, failed: false };
  return { src: read.src, failed: !read.src };
}

/**
 * Generated media from any provider: an image, a video or a 3D model. The
 * event drives it (`generated_media`, or Codex-shape `codex_image_generation`
 * from Codex, Cursor, Droid and older OpenCode), never the provider name.
 * A click opens the file in the Files viewer, read from the chat's machine.
 */
export function GeneratedMediaCard({ event }: { event: MediaEvent }) {
  const view = viewOf(event);
  const scope = useChatRuntimeScope();
  const runsHere = chatRunsOnThisComputer(scope);
  const thumbnail = useThumbnail(view);
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState(false);
  const [revisedOpen, setRevisedOpen] = useState(false);

  const isRunning = view.status === "running";
  const isFailed = view.status === "failed";
  const primary = view.paths[0] ?? null;
  const fileName = primary ? basenameCrossPlatform(primary) || primary : null;
  const title = view.prompt || fileName || headline(view);
  const Icon = KIND_ICON[view.kind];

  const openPrimary = () => {
    if (primary) setOpenPath(primary);
    else if (view.inlineSrc && view.kind === "image") setLightbox(true);
  };
  const canOpen = view.status === "completed" && (Boolean(primary) || Boolean(view.inlineSrc && view.kind === "image"));

  return (
    <motion.div
      initial={{ opacity: 0, y: 2 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.14, ease: "easeOut" }}
      className={cn(
        "overflow-hidden rounded-xl border",
        isFailed ? "border-red-400/20 bg-red-950/20" : "border-fuchsia-400/15 bg-fuchsia-500/[0.04]",
      )}
      data-testid="generated-media-card"
    >
      <div className="flex items-start gap-3 px-4 pb-3 pt-3">
        <div
          className={cn(
            "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
            isFailed ? "bg-red-500/10" : "bg-fuchsia-500/12",
            isRunning && "ade-glow-pulse",
          )}
        >
          {isRunning ? (
            <ChatStatusGlyph status="working" size={14} />
          ) : isFailed ? (
            <XCircle size={16} weight="bold" className="text-red-300/85" />
          ) : (
            <Icon size={16} weight="bold" className="text-fuchsia-200/80" />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <h3 className="text-[length:calc(var(--chat-font-size)*12.5/14)] font-semibold tracking-[-0.005em] text-fuchsia-100">
            {headline(view)}
          </h3>
          <p className="mt-0.5 line-clamp-2 text-[length:calc(var(--chat-font-size)*12/14)] leading-[1.45] text-fg/75">
            {title}
          </p>

          {isRunning && view.background ? (
            <p className="mt-1.5 text-[length:calc(var(--chat-font-size)*11/14)] text-fg/50">
              Runs in the background. The agent is told when it is saved.
            </p>
          ) : null}

          {isFailed && view.error ? (
            <p className="mt-1.5 line-clamp-3 text-[length:calc(var(--chat-font-size)*11/14)] text-red-200/70">{view.error}</p>
          ) : null}

          {view.status === "completed" ? (
            <MediaPreview
              view={view}
              thumbnail={thumbnail.src}
              fileName={fileName}
              title={title}
              canOpen={canOpen}
              onOpen={openPrimary}
            />
          ) : null}

          {view.paths.length > 1 && view.status === "completed" ? (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {view.paths.slice(1).map((path) => (
                <button
                  key={path}
                  type="button"
                  onClick={() => setOpenPath(path)}
                  title={path}
                  className="inline-flex max-w-[16rem] items-center gap-1.5 rounded-md border border-fuchsia-400/15 bg-fuchsia-950/15 px-2 py-1 text-[length:calc(var(--chat-font-size)*11/14)] text-fg/70 transition-colors hover:border-fuchsia-300/30 hover:text-fg"
                >
                  <FileImage size={12} weight="bold" className="shrink-0 text-fuchsia-200/60" />
                  <span className="truncate font-mono">{basenameCrossPlatform(path) || path}</span>
                </button>
              ))}
            </div>
          ) : null}

          {view.storedOnlyInAccount ? (
            <p className="mt-2 text-[length:calc(var(--chat-font-size)*11/14)] text-fg/55">
              Codex kept this image in your OpenAI account and saved no copy on this computer.
            </p>
          ) : null}

          {view.inputImagePaths.length ? (
            <p
              className="mt-2 truncate text-[length:calc(var(--chat-font-size)*11/14)] text-fg/55"
              title={view.inputImagePaths.join("\n")}
            >
              Edited from {view.inputImagePaths.map((path) => basenameCrossPlatform(path) || path).join(", ")}
            </p>
          ) : null}

          {view.revisedPrompt ? (
            <div className="mt-2.5">
              <button
                type="button"
                onClick={() => setRevisedOpen((open) => !open)}
                className="inline-flex items-center gap-1 text-[length:calc(var(--chat-font-size)*10.5/14)] text-fuchsia-200/55 transition-colors hover:text-fuchsia-100"
                aria-expanded={revisedOpen}
              >
                <span aria-hidden>{revisedOpen ? "▾" : "▸"}</span>
                <span>revised prompt</span>
              </button>
              {revisedOpen ? (
                <p className="mt-1 rounded-md border border-fuchsia-400/10 bg-fuchsia-950/15 px-2.5 py-2 text-[length:calc(var(--chat-font-size)*11/14)] italic leading-[1.5] text-fg/65">
                  {view.revisedPrompt}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      {openPath ? (
        <Suspense fallback={null}>
          <ChatAttachmentPreviewModal
            attachmentPath={openPath}
            title={basenameCrossPlatform(openPath) || openPath}
            pin={scope.pin}
            fallbackImageDataUrl={openPath === primary && view.kind === "image" ? thumbnail.src : null}
            openOutsideWorkspaceHere={runsHere}
            onClose={() => setOpenPath(null)}
          />
        </Suspense>
      ) : null}
      {lightbox && view.inlineSrc ? (
        <MediaLightbox src={view.inlineSrc} kind="image" title={title} fileName={fileName ?? "image"} onClose={() => setLightbox(false)} />
      ) : null}
    </motion.div>
  );
}

function MediaPreview({
  view,
  thumbnail,
  fileName,
  title,
  canOpen,
  onOpen,
}: {
  view: MediaView;
  thumbnail: string | null;
  fileName: string | null;
  title: string;
  canOpen: boolean;
  onOpen: () => void;
}) {
  const openLabel = view.kind === "video" ? "Play" : view.kind === "model" ? "Open 3D view" : "Open";
  const format = fileName?.includes(".") ? fileName.slice(fileName.lastIndexOf(".") + 1).toUpperCase() : null;
  if (thumbnail) {
    return (
      <button
        type="button"
        onClick={onOpen}
        disabled={!canOpen}
        aria-label={`${openLabel} ${fileName ?? title}`}
        title={fileName ?? title}
        className="group relative mt-3 inline-flex max-w-full rounded-lg border border-fuchsia-400/12 bg-black/30 p-1 transition-colors hover:border-fuchsia-300/30 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fuchsia-300/45"
      >
        <img src={thumbnail} alt={title} loading="lazy" draggable={false} className="max-h-60 max-w-full rounded object-contain" />
        {view.kind !== "image" ? (
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black/55 text-white/90 ring-1 ring-white/15 backdrop-blur-sm transition-transform group-hover:scale-105">
              {view.kind === "video" ? <Play size={16} weight="fill" /> : <Cube size={17} weight="bold" />}
            </span>
          </span>
        ) : null}
      </button>
    );
  }
  if (!fileName) return null;
  // No picture to draw (a video or model with no preview render, or an image
  // that has not loaded): a tile that opens the viewer, read on the click.
  const TileIcon = view.kind === "video" ? Play : view.kind === "model" ? Cube : FileImage;
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={!canOpen}
      title={view.paths[0] ?? fileName}
      className={cn(
        "group mt-3 flex w-full max-w-sm items-center gap-3 rounded-lg border border-fuchsia-400/12 bg-black/25 px-3 py-2.5 text-left transition-colors",
        "hover:border-fuchsia-300/30 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fuchsia-300/45",
        view.kind !== "image" && "aspect-[16/6]",
      )}
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-fuchsia-500/12 text-fuchsia-100 ring-1 ring-fuchsia-300/15 transition-transform group-hover:scale-105">
        <TileIcon size={16} weight={view.kind === "video" ? "fill" : "bold"} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-mono text-[length:calc(var(--chat-font-size)*11.5/14)] text-fg/80">{fileName}</span>
        <span className="block text-[length:calc(var(--chat-font-size)*10.5/14)] text-fg/45">
          {format ? `${format} · ` : ""}{openLabel}
        </span>
      </span>
    </button>
  );
}
