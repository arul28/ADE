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
  /** True when the result came from reverting back to the original bytes. */
  reverted?: boolean;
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
  /**
   * Optional loader returning a `data:image/...` URL for the current attachment
   * pixels when the preview modal does not already have them in memory.
   */
  loadImageDataUrl?: () => Promise<string>;
};
