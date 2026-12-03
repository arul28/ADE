import { useMemo, useRef, type MutableRefObject } from "react";
import type { AgentChatFileRef } from "../../../shared/types";
import type { OpenProjectBinding } from "../../../shared/types/core";
import { basenameCrossPlatform } from "../../../shared/pathDisplay";
import { readAttachmentImageDataUrl } from "../../lib/attachmentImage";
import { base64ToBytes } from "../../lib/base64";
import { stripDataUrlPrefix } from "../../lib/visualContextFormatting";
import type { AgentChatApi } from "./agentChatApi";
import type {
  ChatAttachmentAnnotateResult,
  ChatAttachmentAnnotateTarget,
  ChatAttachmentAnnotationHandlers,
} from "./chatAttachmentAnnotationTypes";
import {
  attachmentPlanRejection,
  CONSERVATIVE_ATTACHMENT_STAGING_MODE,
  planAttachmentStaging,
  readAttachmentStagingMode,
  stageAttachmentBytesFromFile,
} from "./chatAttachmentStaging";
import {
  attachmentMachine,
  clearDraftAttachmentOriginal,
  draftAttachmentImageMimeType,
  draftAttachmentOriginal,
  draftAttachmentSource,
  rememberAttachmentMachine,
  rememberDraftAttachmentOriginal,
  rememberDraftAttachmentSource,
} from "./draftAttachmentSources";
import { hydrateHeldAttachment, isHeldAttachmentPath, releaseHeldAttachments } from "./heldChatAttachments";

type OriginalBytes = { kind: "bytes"; data: string; filename: string };

/** Where an annotation is staged, read when the save runs (not when the pane rendered). */
export type DraftAnnotationStagingTarget = {
  /** The chat's machine (the composer's runtime binding). */
  binding: OpenProjectBinding | null;
  /** The pin the chat API is called with on that machine. */
  pin: OpenProjectBinding | null;
  /** True while the chat's DAEX Cloud computer rests: the bytes stay on this device. */
  holdOnDevice: boolean;
  api: AgentChatApi;
};

export type DraftAttachmentAnnotationArgs = {
  attachmentsRef: MutableRefObject<AgentChatFileRef[]>;
  attachmentDraftIdsRef: MutableRefObject<string[]>;
  setAttachmentsWithIds: (next: AgentChatFileRef[], ids: readonly string[]) => void;
  /** The attachment at `oldPath` now lives at `newPath`: selections that point at it follow. */
  onAttachmentPathMoved: (oldPath: string, newPath: string) => void;
  stagingTarget: () => DraftAnnotationStagingTarget;
  /** A personal chat's own image reader (`useChatImageReader`), else null. */
  reader: ((path: string) => Promise<{ dataUrl: string }>) | null;
  /** The draft the composer shows (its chat or draft key): a save made for another one is dropped. */
  scopeKey: string;
  /** False once the pane is gone. */
  mountedRef: MutableRefObject<boolean>;
};

/** The chat a save or revert started in, taken before its first wait and used to the end. */
type AnnotationOrigin = DraftAnnotationStagingTarget & {
  scopeKey: string;
  reader: DraftAttachmentAnnotationArgs["reader"];
};

const IMAGE_EXTENSION_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
};

/** `filename` with an extension that says `mimeType`, so a revert stages it as the right type. */
function filenameForMimeType(filename: string, mimeType: string | null): string {
  if (!mimeType || draftAttachmentImageMimeType(filename) === mimeType) return filename;
  const extension = IMAGE_EXTENSION_BY_MIME[mimeType];
  if (!extension) return filename;
  const dot = filename.lastIndexOf(".");
  return `${dot > 0 ? filename.slice(0, dot) : filename}.${extension}`;
}

function dataUrlMimeType(dataUrl: string): string | null {
  const match = /^data:([^;,]+)[;,]/i.exec(dataUrl);
  return match ? match[1]!.toLowerCase() : null;
}

/**
 * Annotating an attached image in the draft.
 *
 * Saving an annotation stages the flattened picture on the chat's machine (by
 * its pin, held on this device while a DAEX Cloud computer rests, the same way
 * a paste is) and puts it over the same attachment: same draft id, same spot
 * in the list, so its chip and its `[Image #k]` token stay where they are. The
 * picture from before the first annotation is kept by the draft id
 * (`draftAttachmentOriginal`), so "Revert to original" works after any number
 * of annotations and after a machine switch.
 */
export function useDraftAttachmentAnnotation(args: DraftAttachmentAnnotationArgs): ChatAttachmentAnnotationHandlers {
  const argsRef = useRef(args);
  argsRef.current = args;

  return useMemo(() => {
    const findTarget = (target: ChatAttachmentAnnotateTarget) => {
      const list = argsRef.current.attachmentsRef.current;
      const ids = argsRef.current.attachmentDraftIdsRef.current;
      let index = target.id ? ids.indexOf(target.id) : -1;
      if (index < 0) index = list.findIndex((attachment) => attachment.path === target.path);
      const attachment = index >= 0 ? list[index] : undefined;
      const id = index >= 0 ? ids[index] : undefined;
      // An attached image file; a linked picture (`image-url`) is not a file to draw on.
      return attachment?.type === "image" && id ? { attachment, id } : null;
    };

    const captureOrigin = (): AnnotationOrigin => {
      const { stagingTarget, scopeKey, reader } = argsRef.current;
      return { ...stagingTarget(), scopeKey, reader };
    };
    /** A picture staged for a draft that is no longer shown: its held bytes go. */
    const dropStaged = (path: string) => {
      if (isHeldAttachmentPath(path)) releaseHeldAttachments([path]);
    };
    /**
     * True when the result can land on the draft the save started in. Another
     * chat open now (or the pane gone) is false: that draft is not touched. The
     * same draft on another machine throws, so the modal says the edit was not
     * saved instead of closing as if it were. Either way `stagedPath` goes.
     */
    const stillOnOrigin = (origin: AnnotationOrigin, stagedPath?: string): boolean => {
      const { mountedRef, scopeKey, stagingTarget } = argsRef.current;
      if (!mountedRef.current || scopeKey !== origin.scopeKey) {
        if (stagedPath) dropStaged(stagedPath);
        return false;
      }
      if ((stagingTarget().binding?.key ?? null) !== (origin.binding?.key ?? null)) {
        if (stagedPath) dropStaged(stagedPath);
        throw new Error("The chat's machine changed while saving; annotate again.");
      }
      return true;
    };

    const readOriginal = async (
      attachment: AgentChatFileRef,
      result: ChatAttachmentAnnotateResult,
      origin: AnnotationOrigin,
    ): Promise<OriginalBytes> => {
      const filename = basenameCrossPlatform(attachment.path) || "image.png";
      // The annotator already has the pixels it opened: no second read of the machine.
      if (result.originalDataUrl) {
        return {
          kind: "bytes",
          data: stripDataUrlPrefix(result.originalDataUrl),
          filename: filenameForMimeType(filename, dataUrlMimeType(result.originalDataUrl)),
        };
      }
      const source = draftAttachmentSource(attachment.path);
      if (source?.kind === "bytes") return { kind: "bytes", data: source.data, filename: source.filename };
      if (isHeldAttachmentPath(attachment.path)) {
        const held = await hydrateHeldAttachment(attachment.path);
        if (held) return { kind: "bytes", data: held.data, filename: held.filename };
      }
      // Read back from the machine the file is on (a personal chat through its own reader).
      const { dataUrl } = await readAttachmentImageDataUrl(
        attachment.path,
        attachmentMachine(attachment.path) ?? origin.binding,
        { reader: origin.reader },
      );
      return { kind: "bytes", data: stripDataUrlPrefix(dataUrl), filename: filenameForMimeType(filename, dataUrlMimeType(dataUrl)) };
    };

    const stageBytes = async (
      bytesToStage: { data: string; filename: string; mimeType: string },
      origin: AnnotationOrigin,
    ): Promise<string> => {
      const { binding, pin, holdOnDevice, api } = origin;
      const bytes = base64ToBytes(bytesToStage.data);
      // The probe is a read of the chat's machine: a resting computer is not asked.
      const mode = holdOnDevice
        ? CONSERVATIVE_ATTACHMENT_STAGING_MODE
        : await readAttachmentStagingMode(pin, api);
      const plan = planAttachmentStaging({ mode, sourcePath: null, requiresByteConversion: false });
      const rejection = attachmentPlanRejection(plan, bytesToStage.filename, bytes.byteLength);
      if (rejection) throw new Error(rejection);
      const staged = await stageAttachmentBytesFromFile({
        file: new File([bytes], bytesToStage.filename, { type: bytesToStage.mimeType || "image/png" }),
        filename: bytesToStage.filename,
        requiresHeicConversion: false,
        pin,
        api,
        holdOnDevice,
      });
      // The bytes go with the draft on a machine switch, and draw its preview.
      rememberDraftAttachmentSource(staged.path, { kind: "bytes", data: bytesToStage.data, filename: bytesToStage.filename });
      rememberAttachmentMachine(staged.path, binding);
      return staged.path;
    };

    /** Puts the staged picture over the attachment `id`, wherever it is now. */
    const putPath = (id: string, newPath: string) => {
      const { attachmentsRef, attachmentDraftIdsRef, setAttachmentsWithIds, onAttachmentPathMoved } = argsRef.current;
      const list = attachmentsRef.current;
      const ids = attachmentDraftIdsRef.current;
      const index = ids.indexOf(id);
      const current = index >= 0 ? list[index] : undefined;
      if (!current) {
        // Taken out of the box while the picture saved: nothing to put it on.
        dropStaged(newPath);
        return;
      }
      const oldPath = current.path;
      if (oldPath === newPath) return;
      setAttachmentsWithIds(list.map((attachment, at) => (at === index ? { ...attachment, path: newPath } : attachment)), ids);
      onAttachmentPathMoved(oldPath, newPath);
      if (isHeldAttachmentPath(oldPath)) releaseHeldAttachments([oldPath]);
    };

    return {
      save: async (target, result) => {
        // The chat's machine, pin, API and reader as the save starts: a chat
        // or project switch while it stages never sends it somewhere else.
        const origin = captureOrigin();
        const found = findTarget(target);
        if (!found) throw new Error("That image isn't attached anymore.");
        // The picture before the first annotation, kept by id.
        const original = draftAttachmentOriginal(found.id) ? null : await readOriginal(found.attachment, result, origin);
        if (!stillOnOrigin(origin)) return;
        const newPath = await stageBytes(result, origin);
        if (!stillOnOrigin(origin, newPath)) return;
        if (original) rememberDraftAttachmentOriginal(found.id, original);
        putPath(found.id, newPath);
      },
      revert: async (target) => {
        const origin = captureOrigin();
        const found = findTarget(target);
        if (!found) throw new Error("That image isn't attached anymore.");
        const original = draftAttachmentOriginal(found.id);
        if (!original) throw new Error("The original picture isn't kept anymore. Remove the image and attach it again.");
        const newPath = await stageBytes({
          data: original.data,
          filename: original.filename,
          mimeType: draftAttachmentImageMimeType(original.filename),
        }, origin);
        if (!stillOnOrigin(origin, newPath)) return;
        // Back to where it started: the next annotation reads this picture
        // again. Cleared before the path moves, so the render the move
        // brings already hides "Revert to original".
        clearDraftAttachmentOriginal(found.id);
        putPath(found.id, newPath);
      },
      canRevert: (target) => {
        const found = findTarget(target);
        return Boolean(found && draftAttachmentOriginal(found.id));
      },
    } satisfies ChatAttachmentAnnotationHandlers;
  }, []);
}
