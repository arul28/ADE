import { Suspense, lazy, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { PencilSimple, X } from "@phosphor-icons/react";
import type { OpenProjectBinding } from "../../../shared/types/core";
import { createMonacoModelRegistry } from "../files/monacoModelRegistry";
import { resolveLanguageId } from "../files/filePresentation";
import { createPinnedFilesApi } from "../files/v2/pinnedFilesApi";
import { noChatMachineError } from "./chatMachinePin";
import { editorTabId, type EditorTab } from "../files/v2/editorGroupsStore";
import { resolveViewerKind } from "../files/v2/viewerRegistry";
import { ViewerHost } from "../files/v2/ViewerHost";
import {
  resolveAttachmentWorkspaceTarget,
  type AttachmentViewerTarget,
} from "./attachmentViewerTarget";
import { Dialog } from "../ui/dialog";
import { useChatImageReader, useChatPaneScope } from "./agentChatApi";
import { useAppearanceStore } from "../../state/appearanceStore";
import { plainErrorText } from "../../lib/plainError";
import { BRAND } from "../../../shared/brand";
import { readAttachmentImageDataUrl } from "../../lib/attachmentImage";
import { Banner } from "../ui/notice";
import type { ChatAttachmentAnnotateCallbacks } from "./chatAttachmentAnnotationTypes";
import type { ImageAnnotatorSaveResult } from "./ImageAnnotator";

/**
 * The annotator (its engine, toolbar and canvas output) loads only when a
 * person presses Annotate, so the preview popup stays as light as it was.
 */
const ImageAnnotator = lazy(() => import("./ImageAnnotator").then((module) => ({ default: module.ImageAnnotator })));

const IMAGE_PATH_PATTERN = /\.(png|jpe?g|gif|webp|bmp|avif)$/i;

type AnnotateSource =
  | { status: "loading" }
  | { status: "ready"; dataUrl: string }
  | { status: "error"; message: string };

/** `shot.jpg` → `shot.png`: the annotator always writes a PNG. */
export function annotatedFilename(title: string): string {
  const base = title.trim() || "image";
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return `${stem}.png`;
}

type ResolveState =
  | { status: "loading" }
  | { status: "ready"; target: AttachmentViewerTarget }
  | { status: "error"; message: string };

/**
 * A staged or sent chat attachment, opened full-size with the Files tab's own
 * viewer platform.
 *
 * Reuse, not a fork: the viewer is chosen by `resolveViewerKind` and rendered
 * by `ViewerHost`, so a PDF, a CSV, a video, an office document and a source
 * file all render here exactly as they do in Files, and a viewer added there
 * shows up here with no change. The only thing this component owns is the
 * dialog chrome and locating the attachment inside a workspace.
 *
 * Editing is deliberately out of scope. `ViewerHost` derives `readOnly` from
 * whether the payload round-trips as text, so a code or markdown attachment
 * would technically be writable; the popup never surfaces a save affordance and
 * an attachment is a snapshot the user handed to an agent, not a project file.
 */
export function ChatAttachmentPreviewModal({
  attachmentPath,
  title,
  pin,
  fallbackImageDataUrl,
  openOutsideWorkspaceHere = false,
  annotation = null,
  initialAnnotate = false,
  onClose,
}: {
  attachmentPath: string;
  title: string;
  pin: OpenProjectBinding | null;
  /**
   * Preview bytes the chip already holds for an image attachment. Used only
   * when workspace resolution fails — an attachment staged with no project
   * open lands in system temp, outside every workspace, and would otherwise
   * lose a preview that used to work.
   */
  fallbackImageDataUrl?: string | null;
  /**
   * The chat runs on this computer (`chatRunsOnThisComputer`), so a file
   * outside every workspace (an agent's temp folder) may open as a loose
   * folder of this disk (`files.openExternalPath`). Never set for a chat on
   * another machine: that path names a file over there.
   */
  openOutsideWorkspaceHere?: boolean;
  /**
   * Set for a staged image the user can still change: the header gets an
   * Annotate button that opens the image annotator in this popup. Saving
   * swaps the shown image for the marked-up one in place.
   */
  annotation?: ChatAttachmentAnnotateCallbacks | null;
  /** Open straight into the annotator (the tile's pencil). Ignored without `annotation`. */
  initialAnnotate?: boolean;
  onClose: () => void;
}) {
  // No known computer: the preview says so instead of reading.
  const files = useMemo(() => (pin ? createPinnedFilesApi(pin) : null), [pin]);
  const theme = useAppearanceStore((s) => s.theme);
  const registryRef = useRef(createMonacoModelRegistry());
  const containerRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const [state, setState] = useState<ResolveState>({ status: "loading" });
  const [annotating, setAnnotating] = useState(false);
  const [annotateSource, setAnnotateSource] = useState<AnnotateSource>({ status: "loading" });
  const [annotateAttempt, setAnnotateAttempt] = useState(0);
  // The marked-up picture, shown in place of the file as soon as it is saved,
  // so the edit shows at once instead of after the re-staged file is read.
  const [editedImageUrl, setEditedImageUrl] = useState<string | null>(null);
  // Bumped on save and revert so the viewer reads the attachment afresh.
  const [viewerEpoch, setViewerEpoch] = useState(0);
  const chatImageReader = useChatImageReader();
  const annotationRef = useRef(annotation);
  annotationRef.current = annotation;
  const fallbackRef = useRef(fallbackImageDataUrl);
  fallbackRef.current = fallbackImageDataUrl;
  const editedRef = useRef(editedImageUrl);
  editedRef.current = editedImageUrl;
  const readerRef = useRef(chatImageReader);
  readerRef.current = chatImageReader;
  const pinRef = useRef(pin);
  pinRef.current = pin;

  // A personal chat's files are in its own store, not in any project
  // workspace, and with no project open there is no file service to ask.
  const personalChat = useChatPaneScope() != null;

  useEffect(() => {
    let cancelled = false;
    if (personalChat) {
      setState({ status: "error", message: "This attachment can't be previewed in this chat." });
      return undefined;
    }
    setState({ status: "loading" });
    // `Promise.resolve().then` so a bridge that throws synchronously (no
    // `window.ade.files` at all) becomes the same error state as a rejected
    // read, instead of escaping the effect and taking the transcript down.
    Promise.resolve()
      .then(() => {
        if (!files) throw noChatMachineError();
        return files.listWorkspaces({});
      })
      .then(async (workspaces) => {
        if (cancelled) return;
        const target = resolveAttachmentWorkspaceTarget(attachmentPath, workspaces)
          ?? (openOutsideWorkspaceHere ? await openHereOutsideWorkspaces(attachmentPath) : null);
        if (cancelled) return;
        if (!target) {
          setState({
            status: "error",
            message: openOutsideWorkspaceHere
              ? "This file is outside every open workspace, so it can't be previewed here."
              : "This attachment is outside every open workspace, so it can't be previewed here.",
          });
          return;
        }
        setState({ status: "ready", target });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setState({
          status: "error",
          message: plainErrorText(error, `${BRAND.NAME} couldn't open the attachment.`),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [files, attachmentPath, personalChat, openOutsideWorkspaceHere]);

  const registry = registryRef.current;
  // The popup owns its Monaco models; nothing else shares this registry, so
  // closing it must free them or every preview leaks one model per file.
  useEffect(() => () => registry.disposeAll(), [registry]);

  const tab: EditorTab | null = useMemo(() => {
    if (state.status !== "ready") return null;
    const { workspaceId, relativePath } = state.target;
    return {
      id: editorTabId(workspaceId, relativePath),
      workspaceId,
      laneId: null,
      path: relativePath,
      title,
      viewerKind: resolveViewerKind({ path: relativePath }),
      languageId: resolveLanguageId(relativePath),
      preview: true,
      pinned: false,
    };
  }, [state, title]);

  const isImage = tab?.viewerKind === "image"
    || Boolean(fallbackImageDataUrl)
    || Boolean(editedImageUrl)
    || IMAGE_PATH_PATTERN.test(attachmentPath);
  const canAnnotate = Boolean(annotation) && isImage;

  useEffect(() => {
    if (initialAnnotate && annotation) setAnnotating(true);
    // Only the first open decides; a later prop change must not reopen it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The pixels the annotator draws on: the latest edit, else the bytes the
  // tile already holds, else the owner's loader, else a read on the
  // attachment's own machine. Read once per open (or Retry), never per render.
  useEffect(() => {
    if (!annotating) return undefined;
    let cancelled = false;
    setAnnotateSource({ status: "loading" });
    Promise.resolve()
      .then(async () => {
        const known = editedRef.current ?? fallbackRef.current;
        if (known) return known;
        const loader = annotationRef.current?.loadImageDataUrl;
        if (loader) return loader();
        const result = await readAttachmentImageDataUrl(attachmentPath, pinRef.current, { reader: readerRef.current });
        return result.dataUrl;
      })
      .then((dataUrl) => {
        if (!cancelled) setAnnotateSource({ status: "ready", dataUrl });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setAnnotateSource({ status: "error", message: plainErrorText(error, "The image couldn't be read.") });
        }
      });
    return () => {
      cancelled = true;
    };
    // `attachmentPath` is read at open time; a re-stage while open must not reload the annotator.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [annotating, annotateAttempt]);

  const saveAnnotation = async (result: ImageAnnotatorSaveResult) => {
    const callbacks = annotationRef.current;
    if (!callbacks) throw new Error("This attachment can no longer be changed.");
    await callbacks.onSave({ data: result.data, mimeType: result.mimeType, filename: annotatedFilename(title) });
    setEditedImageUrl(`data:${result.mimeType};base64,${result.data}`);
    setViewerEpoch((n) => n + 1);
    setAnnotating(false);
    closeButtonRef.current?.focus({ preventScroll: true });
  };

  const revertAnnotation = async () => {
    const callbacks = annotationRef.current;
    if (!callbacks?.onRevertToOriginal) return;
    await callbacks.onRevertToOriginal();
    setEditedImageUrl(null);
    setViewerEpoch((n) => n + 1);
    setAnnotating(false);
    closeButtonRef.current?.focus({ preventScroll: true });
  };

  const stopAnnotating = () => {
    setAnnotating(false);
    closeButtonRef.current?.focus({ preventScroll: true });
  };

  // Escape closes — but a viewer that answers Escape itself (Monaco's find
  // widget) stops it at its own node, so the close listens where the viewer
  // can stop it: on the way back up through this dialog's React tree. The
  // shared Dialog's document-level Escape only closes when the key did not
  // start inside the viewer area.
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape") return;
    // The annotator answers its own Escape (finish a label, leave a crop,
    // ask before discarding marks); the popup never closes under it.
    if (annotating) {
      event.stopPropagation();
      return;
    }
    event.stopPropagation();
    onClose();
  };

  // Scroll lock, focus trap and focus return are the Dialog's.
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
      hideHeader
      testId="chat-attachment-preview"
      // While annotating, a stray Escape or a click on the scrim must not
      // throw away marks: only the annotator's own Cancel and Done leave.
      dismissible={!annotating}
      // Mounted inside the attachment chip: clicks in the viewer never reach it.
      stopClickPropagation
      width="min(92vw, 1200px)"
      height="min(85vh, 900px)"
      bodyPadding={false}
      scrollBody={false}
      bodyStyle={{ display: "flex", flexDirection: "column" }}
      // Viewers render for this dark surface in every theme.
      panelStyle={{ background: "var(--surface-1, #111)", borderRadius: 6 }}
      initialFocusRef={closeButtonRef}
      onEscapeKeyDown={(event) => {
        if (annotating || containerRef.current?.contains(event.target as Node)) {
          // Let it reach the viewer first; `handleKeyDown` closes after.
          event.preventDefault();
          return;
        }
        event.stopPropagation();
      }}
    >
      <div ref={containerRef} className="flex min-h-0 flex-1 flex-col" onKeyDown={handleKeyDown}>
        <div className="flex shrink-0 items-center gap-2 border-b border-fg/8 px-3 py-2">
          <span className="min-w-0 flex-1 truncate text-[11px] text-fg/80" title={attachmentPath}>
            {title}
          </span>
          {canAnnotate && !annotating ? (
            <button
              type="button"
              className="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-fg/10 bg-black/40 px-2 text-[11px] text-white/80 transition-colors hover:bg-black hover:text-white"
              title="Draw, label, blur or crop this image"
              data-testid="chat-attachment-annotate"
              onClick={() => setAnnotating(true)}
            >
              <PencilSimple size={12} weight="bold" />
              Annotate
            </button>
          ) : null}
          <button
            ref={closeButtonRef}
            hidden={annotating}
            type="button"
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-fg/10 bg-black/40 text-white/75 transition-colors hover:bg-black hover:text-white"
            title="Close"
            aria-label="Close"
            onClick={onClose}
          >
            <X size={13} weight="bold" />
          </button>
        </div>
        <div className={annotating ? "flex min-h-0 flex-1 flex-col" : "min-h-0 flex-1"}>
          {annotating && annotation ? (
            annotateSource.status === "loading" ? (
              <Centered>Opening {title}…</Centered>
            ) : annotateSource.status === "error" ? (
              <div className="flex h-full items-center justify-center p-6">
                <Banner
                  layout="inline"
                  model={{
                    id: "chat-attachment-annotate-load",
                    tone: "error",
                    title: "The image couldn't be opened for markup",
                    detail: annotateSource.message,
                    report: false,
                    actions: [
                      { label: "Retry", onClick: () => setAnnotateAttempt((n) => n + 1) },
                      { label: "Back to preview", variant: "secondary", onClick: stopAnnotating },
                    ],
                  }}
                />
              </div>
            ) : (
              <Suspense fallback={<Centered>Opening {title}…</Centered>}>
                <ImageAnnotator
                  imageDataUrl={annotateSource.dataUrl}
                  title={title}
                  canRevertToOriginal={annotation.canRevertToOriginal === true}
                  onSave={saveAnnotation}
                  onRevertToOriginal={annotation.onRevertToOriginal ? revertAnnotation : undefined}
                  onCancel={stopAnnotating}
                />
              </Suspense>
            )
          ) : editedImageUrl ? (
            <div className="flex h-full items-center justify-center p-4">
              <img
                src={editedImageUrl}
                alt={title}
                className="max-h-full max-w-full rounded object-contain"
                data-testid="chat-attachment-annotated-image"
              />
            </div>
          ) : state.status === "loading" ? (
            <Centered>Opening {title}…</Centered>
          ) : state.status === "error" ? (
            fallbackImageDataUrl ? (
              <div className="flex h-full items-center justify-center p-4">
                <img
                  src={fallbackImageDataUrl}
                  alt={title}
                  className="max-h-full max-w-full rounded object-contain"
                />
              </div>
            ) : (
              <Centered tone="danger">{state.message}</Centered>
            )
          ) : tab && files ? (
            <ViewerHost
              key={viewerEpoch}
              workspaceId={state.target.workspaceId}
              files={files}
              rootPath={state.target.rootPath}
              tab={tab}
              theme={theme}
              registry={registry}
            />
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}

/**
 * A file of this disk outside every workspace, as the loose folder the Files
 * tab opens for a Finder path. Null when it cannot be opened (gone, a folder,
 * no external-files support in this runtime). Local only: see the prop.
 */
async function openHereOutsideWorkspaces(path: string): Promise<AttachmentViewerTarget | null> {
  try {
    const opened = await window.ade.files.openExternalPath({ path });
    if (opened.pathType !== "file" || !opened.openPath) return null;
    return { workspaceId: opened.workspace.id, rootPath: opened.workspace.rootPath, relativePath: opened.openPath };
  } catch {
    return null;
  }
}

function Centered({ children, tone }: { children: React.ReactNode; tone?: "danger" }) {
  return (
    <div
      className={`flex h-full items-center justify-center p-6 text-center text-sm ${
        tone === "danger" ? "text-red-300/80" : "text-fg/55"
      }`}
    >
      {children}
    </div>
  );
}
