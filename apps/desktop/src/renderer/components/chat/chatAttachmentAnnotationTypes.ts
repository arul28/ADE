/**
 * Shared contract between the chat composer / draft store and the attachment
 * preview / image annotator UI.
 */

export type ChatAttachmentAnnotateResult = {
  /** Base64-encoded image bytes (without a `data:...;base64,` prefix). */
  data: string;
  /** Filename for the saved image (e.g. "screenshot.png"). */
  filename: string;
  /** MIME type of `data`, typically "image/png" for flattened annotations. */
  mimeType: string;
  /**
   * Data URL of the pixels that were opened for annotation, so the first edit
   * can snapshot the original bytes without re-reading from disk or a remote
   * machine.
   */
  originalDataUrl?: string;
};

export type ChatAttachmentAnnotateTarget = {
  /** Stable draft attachment ID when present. */
  id?: string | null;
  /** Current attachment path on the target machine (or `ade-held:` stand-in). */
  path: string;
};

export type ChatAttachmentAnnotateCallbacks = {
  /** Flatten & re-stage annotated image bytes onto the same attachment. */
  onSave: (result: ChatAttachmentAnnotateResult) => Promise<void>;
  /** True when original pre-annotation bytes are available to revert to. */
  canRevertToOriginal?: boolean;
  /** Restore original pre-annotation bytes onto the same attachment ID. */
  onRevertToOriginal?: () => Promise<void>;
};

export type ChatAttachmentAnnotationHandlers = {
  save: (target: ChatAttachmentAnnotateTarget, result: ChatAttachmentAnnotateResult) => Promise<void>;
  revert?: (target: ChatAttachmentAnnotateTarget) => Promise<void>;
  canRevert?: (target: ChatAttachmentAnnotateTarget) => boolean;
};

export function annotationCallbacksFor(
  handlers: ChatAttachmentAnnotationHandlers | null | undefined,
  target: ChatAttachmentAnnotateTarget,
): ChatAttachmentAnnotateCallbacks | null {
  if (!handlers) return null;
  return {
    onSave: (result) => handlers.save(target, result),
    canRevertToOriginal: handlers.canRevert?.(target) ?? false,
    onRevertToOriginal: handlers.revert ? () => handlers.revert!(target) : undefined,
  };
}
