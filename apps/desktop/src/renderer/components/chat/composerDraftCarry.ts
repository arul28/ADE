import type {
  AgentChatContextAttachment,
  AgentChatFileRef,
  AppControlContextItem,
  BuiltInBrowserContextItem,
  IosElementContextItem,
  OpenProjectBinding,
} from "../../../shared/types";
import { renumberAttachmentTokens } from "../../../shared/attachmentLabels";
import { isPortableDraftAttachment, partitionDraftMachineAttachments } from "./draftAttachmentTransfer";

/** All a person put in a prompt box, on its way to another one. Model and settings stay with their box. */
export type ComposerDraftContent = {
  text: string;
  mentionLabels: Record<string, string>;
  attachments: AgentChatFileRef[];
  attachmentDraftIds: string[];
  contextAttachments: AgentChatContextAttachment[];
  iosContextItems: IosElementContextItem[];
  appControlContextItems: AppControlContextItem[];
  builtInBrowserContextItems: BuiltInBrowserContextItem[];
  /** Where the files are. */
  machine: OpenProjectBinding | null;
  /** Files and selected elements that stay in the old box (`ComposerFileRoom`). */
  leftBehind: number;
};

/**
 * Which files a box takes from another one: all (the same machine), the ones
 * that can be copied to its machine, or none (a draft's files are all from
 * one machine, and it holds some from elsewhere).
 */
export type ComposerFileRoom = "all" | "copies" | "none";

export function isSameMachine(a: OpenProjectBinding | null, b: OpenProjectBinding | null): boolean {
  if (!a || !b) return a === b;
  if (a.key === b.key) return true;
  return a.kind === "remote" ? b.kind === "remote" && a.targetId === b.targetId : b.kind !== "remote";
}

/** The part of a box's content that a box with this room can take. */
export function draftContentFor(
  room: ComposerFileRoom,
  box: Omit<ComposerDraftContent, "leftBehind">,
  linkedVisualPaths: ReadonlySet<string>,
): ComposerDraftContent {
  if (room === "all") return { ...box, leftBehind: 0 };
  const { removedAttachments, linkedAttachments, movableAttachments } = partitionDraftMachineAttachments(box.attachments, linkedVisualPaths);
  const removed = room === "none"
    ? [...removedAttachments, ...movableAttachments]
    : removedAttachments;
  const stays = new Set<AgentChatFileRef>([...removed, ...linkedAttachments]);
  const visuals = box.iosContextItems.length + box.appControlContextItems.length + box.builtInBrowserContextItems.length;
  const attachments = box.attachments.filter((attachment) => !stays.has(attachment));
  return {
    ...box,
    text: renumberAttachmentTokens(box.text, box.attachments, attachments),
    attachments,
    attachmentDraftIds: box.attachmentDraftIds.filter((_, index) => !stays.has(box.attachments[index]!)),
    iosContextItems: [],
    appControlContextItems: [],
    builtInBrowserContextItems: [],
    leftBehind: removed.length + visuals,
  };
}

/** The files a send must copy to the chat's machine, when it is another one. */
export function carriedMachineFiles(attachments: readonly AgentChatFileRef[]): string[] {
  return attachments.flatMap((attachment) => isPortableDraftAttachment(attachment) ? [] : [attachment.path]);
}
