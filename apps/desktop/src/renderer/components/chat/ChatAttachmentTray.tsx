import { Suspense, forwardRef, lazy, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { ArrowClockwise, Check, Copy, GithubLogo, Globe, Image, PencilSimple, WarningCircle, X } from "@phosphor-icons/react";
import type { AgentChatContextAttachment, AgentChatFileRef, ChatSurfaceMode } from "../../../shared/types";
import type { OpenProjectBinding } from "../../../shared/types/core";
import { chatContextAttachmentKey } from "../../../shared/chatContextAttachments";
import { readAttachmentImageDataUrl } from "../../lib/attachmentImage";
import { useChatImageReader } from "./agentChatApi";
import { copyPictureToClipboard } from "../ui/MediaLightbox";
import { formatAttachmentSize } from "../../../shared/chatAttachmentLimits";
import { githubIssueIdentifier } from "../../../shared/laneGitHubIssue";
import { cn } from "../ui/cn";
import { getFileIcon } from "../files/filePresentation";
import { GITHUB_BRAND } from "../lanes/githubBrand";
import { JiraMark } from "../lanes/jiraBrand";
import { LinearMark, LINEAR_BRAND } from "../lanes/linearBrand";
import { fgTint } from "../lanes/laneDesignTokens";
import { ChatInlineAudio } from "./ChatInlineMedia";
import { isInlineAudioAttachment } from "./chatInlineMediaUtils";
import { useChatRuntimeScope } from "./ChatRuntimeScope";
import type {
  ChatAttachmentAnnotateCallbacks,
  ChatAttachmentAnnotateResult,
  ChatAttachmentAnnotateTarget,
} from "./chatAttachmentAnnotationTypes";
/**
 * The preview popup pulls in the whole Files viewer platform — Monaco, the PDF
 * and document renderers, the CSV grid. That is a large amount of code for a
 * surface most chats never open, and the composer is on the app's hottest
 * render path, so it loads on first open rather than with the tray.
 */
const ChatAttachmentPreviewModal = lazy(() => import("./ChatAttachmentPreviewModal")
  .then((module) => ({ default: module.ChatAttachmentPreviewModal })));

/**
 * The open-on-demand preview popup every attachment chip shares, so one popup
 * renders the whole set rather than each chip growing its own.
 *
 * `fallbackImageDataUrl` is the only thing the two callers differ on: an image
 * thumbnail has already loaded bytes, and those are the only way to render an
 * attachment that lives outside every workspace, where the Files viewers
 * cannot reach it. A file chip has no such bytes and passes nothing.
 *
 * `annotation` is set for a staged image the user may still change; the popup
 * then offers Annotate, and `openAnnotate` opens straight into it.
 */
export function useAttachmentPreview(args: {
  path: string;
  title: string;
  pin: OpenProjectBinding | null;
  fallbackImageDataUrl?: string | null;
  annotation?: ChatAttachmentAnnotateCallbacks | null;
}): { open: () => void; openAnnotate: () => void; element: ReactNode } {
  const [expanded, setExpanded] = useState<null | { annotate: boolean }>(null);
  return {
    open: () => setExpanded({ annotate: false }),
    openAnnotate: () => setExpanded({ annotate: true }),
    element: expanded ? (
      <Suspense fallback={null}>
        <ChatAttachmentPreviewModal
          attachmentPath={args.path}
          title={args.title}
          pin={args.pin}
          fallbackImageDataUrl={args.fallbackImageDataUrl}
          annotation={args.annotation}
          initialAnnotate={expanded.annotate}
          onClose={() => setExpanded(null)}
        />
      </Suspense>
    ) : null,
  };
}

/**
 * The same preview popup, for a caller that picks the attachment at click time
 * — the composer's inline `[Image #k]` chips are DOM nodes, not components, so
 * they cannot each own a `useAttachmentPreview`.
 */
export function ChatAttachmentPreviewDialog({
  target,
  pin,
  annotation = null,
  onClose,
}: {
  target: { path: string; title: string; fallbackImageDataUrl?: string | null } | null;
  pin: OpenProjectBinding | null;
  /** Offer Annotate for this image (a staged image the user may still change). */
  annotation?: ChatAttachmentAnnotateCallbacks | null;
  onClose: () => void;
}) {
  if (!target) return null;
  return (
    <Suspense fallback={null}>
      <ChatAttachmentPreviewModal
        attachmentPath={target.path}
        title={target.title}
        pin={pin}
        fallbackImageDataUrl={target.fallbackImageDataUrl}
        annotation={annotation}
        onClose={onClose}
      />
    </Suspense>
  );
}

function attachmentName(path: string): string {
  // Split on both POSIX and Windows separators so a Windows path
  // like "C:\\Users\\foo\\bar.png" yields "bar.png" instead of the
  // full path.
  const segments = path.split(/[/\\]/);
  return segments.pop() || path;
}

/**
 * Keep the head and the extension, elide the middle. A file chip's two useful
 * ends are what the user named it and what type it is; truncating from the
 * right throws the second one away, which is exactly the part that tells them
 * whether they attached the PDF or the spreadsheet.
 */
function middleTruncateFilename(name: string, maxLength = 32): string {
  if (name.length <= maxLength) return name;
  const head = Math.ceil((maxLength - 1) / 2);
  const tail = Math.floor((maxLength - 1) / 2);
  return `${name.slice(0, head)}…${name.slice(name.length - tail)}`;
}

/**
 * The linked-hover ring: a tray item lit while its inline `[Image #k]` chip in
 * the composer is hovered, and the reverse. Accent-tinted like the tray tone.
 */
const LINKED_HOVER_CLASS =
  "ring-1 ring-[color:color-mix(in_srgb,var(--chat-accent)_60%,transparent)] shadow-[0_0_0_3px_color-mix(in_srgb,var(--chat-accent)_18%,transparent)]";

type LinkedHoverProps = {
  /** True while this item's inline chip is hovered. */
  highlighted?: boolean;
  /** Reports pointer enter/leave so the matching inline chip can light up. */
  onHoverChange?: (hovered: boolean) => void;
};

function linkedHoverHandlers(onHoverChange: LinkedHoverProps["onHoverChange"]) {
  if (!onHoverChange) return {};
  return {
    onMouseEnter: () => onHoverChange(true),
    onMouseLeave: () => onHoverChange(false),
  };
}

export type ChatAttachmentPendingImage = {
  id: string;
  name: string;
  previewUrl?: string | null;
  /**
   * Why the save failed, as a person reads it. Set: the tile (and its inline
   * token in the prompt) shows the failure with Retry and Remove instead of
   * "Saving".
   */
  error?: string | null;
  /** The failure was the link to the chat's machine: Retry, but nothing for ADE to hear about. */
  connectionTrouble?: boolean;
};

export const CHAT_IMAGE_ATTACHMENT_FOCUS_SELECTOR = "[data-chat-image-attachment-focus-target='true']";

function focusAdjacentImageAttachment(currentTarget: HTMLElement, delta: -1 | 1): boolean {
  const root = currentTarget.closest("[data-chat-attachment-tray='true']");
  if (!(root instanceof HTMLElement)) return false;
  const targets = Array.from(root.querySelectorAll<HTMLElement>(CHAT_IMAGE_ATTACHMENT_FOCUS_SELECTOR));
  const currentIndex = targets.findIndex((target) => target === currentTarget || target.contains(currentTarget));
  if (currentIndex < 0) return false;
  const next = targets[currentIndex + delta];
  if (!next) return false;
  next.focus({ preventScroll: true });
  return true;
}

function handleImageAttachmentKeyDown(
  event: KeyboardEvent<HTMLElement>,
  args: {
    onRemove?: () => void;
    onFocusPrompt?: () => void;
  },
): void {
  if (event.key === "ArrowDown") {
    if (!args.onFocusPrompt) return;
    event.preventDefault();
    event.stopPropagation();
    args.onFocusPrompt();
    return;
  }
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    if (!focusAdjacentImageAttachment(event.currentTarget, event.key === "ArrowLeft" ? -1 : 1)) return;
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (event.key !== "Backspace" && event.key !== "Delete") return;
  if (!args.onRemove) return;
  event.preventDefault();
  event.stopPropagation();
  args.onRemove();
  args.onFocusPrompt?.();
}

function ContextAttachmentChip({
  attachment,
  onRemove,
  onOpen,
}: {
  attachment: AgentChatContextAttachment;
  onRemove?: (key: string) => void;
  onOpen?: (attachment: AgentChatContextAttachment) => void;
}) {
  switch (attachment.type) {
    case "linear_issue":
      return <LinearIssueContextChip attachment={attachment} onRemove={onRemove} onOpen={onOpen} />;
    case "github_issue":
      return <GitHubIssueContextChip attachment={attachment} onRemove={onRemove} onOpen={onOpen} />;
    case "jira_issue":
      return <JiraIssueContextChip attachment={attachment} onRemove={onRemove} onOpen={onOpen} />;
  }
}

function LinearIssueContextChip({
  attachment,
  onRemove,
  onOpen,
}: {
  attachment: AgentChatContextAttachment;
  onRemove?: (key: string) => void;
  onOpen?: (attachment: AgentChatContextAttachment) => void;
}) {
  if (attachment.type !== "linear_issue") return null;
  const issue = attachment.issue;
  const projectLabel = issue.projectName?.trim() || issue.projectSlug || issue.teamKey || null;
  const title = [
    attachment.issue.identifier,
    attachment.issue.title,
    projectLabel,
    attachment.issue.stateName,
  ].filter(Boolean).join(" - ");

  return (
    <span
      className={cn(
        "ade-liquid-glass-pill group inline-flex max-w-full items-center gap-2 rounded-[var(--chat-radius-pill)] border px-2.5 py-1.5 text-[10px] transition-colors",
        onOpen ? "cursor-pointer" : "",
      )}
      style={{
        borderColor: LINEAR_BRAND.borderSubtle,
        background: LINEAR_BRAND.surface,
        color: LINEAR_BRAND.text,
      }}
      title={title}
      data-testid="linear-issue-context-chip"
      onClick={onOpen ? () => onOpen(attachment) : undefined}
    >
      <span
        className="flex h-4 w-4 shrink-0 items-center justify-center rounded"
        style={{ background: LINEAR_BRAND.surfaceHover, color: LINEAR_BRAND.primaryBright }}
      >
        <LinearMark size={9} />
      </span>
      <span
        className="shrink-0 rounded font-mono text-[10px] font-semibold"
        style={{ background: fgTint(8), color: LINEAR_BRAND.text, padding: "1px 4px" }}
      >
        {attachment.issue.identifier}
      </span>
      <span className="min-w-0 max-w-[240px] truncate font-sans text-[11px] font-medium text-fg/90">
        {attachment.issue.title}
      </span>
      {projectLabel ? (
        <span
          className="hidden shrink-0 rounded font-mono text-[9px] sm:inline"
          style={{ background: fgTint(5), color: LINEAR_BRAND.textMuted, padding: "1px 4px" }}
        >
          {projectLabel}
        </span>
      ) : null}
      {onRemove ? (
        <button
          type="button"
          className="rounded-full text-current/55 transition-colors hover:bg-fg/[0.06] hover:text-current"
          title={`Remove ${attachment.issue.identifier}`}
          aria-label={`Remove ${attachment.issue.identifier}`}
          onClick={(event) => {
            event.stopPropagation();
            onRemove(chatContextAttachmentKey(attachment));
          }}
        >
          <X size={10} weight="bold" />
        </button>
      ) : null}
    </span>
  );
}

function GitHubIssueContextChip({
  attachment,
  onRemove,
  onOpen,
}: {
  attachment: AgentChatContextAttachment;
  onRemove?: (key: string) => void;
  onOpen?: (attachment: AgentChatContextAttachment) => void;
}) {
  if (attachment.type !== "github_issue") return null;
  const issue = attachment.issue;
  const identifier = githubIssueIdentifier(issue);
  const title = [identifier, issue.title, issue.state].filter(Boolean).join(" - ");
  return (
    <span
      className={cn(
        "ade-liquid-glass-pill group inline-flex max-w-full items-center gap-2 rounded-[var(--chat-radius-pill)] border px-2.5 py-1.5 text-[10px] transition-colors",
        onOpen ? "cursor-pointer" : "",
      )}
      style={{
        borderColor: GITHUB_BRAND.borderSubtle,
        background: GITHUB_BRAND.surface,
        color: GITHUB_BRAND.text,
      }}
      title={title}
      data-testid="github-issue-context-chip"
      onClick={onOpen ? () => onOpen(attachment) : undefined}
    >
      <span
        className="flex h-4 w-4 shrink-0 items-center justify-center rounded"
        style={{ background: GITHUB_BRAND.surfaceHover, color: GITHUB_BRAND.primaryBright }}
      >
        <GithubLogo size={11} weight="fill" />
      </span>
      <span
        className="shrink-0 rounded font-mono text-[10px] font-semibold"
        style={{ background: fgTint(8), color: GITHUB_BRAND.text, padding: "1px 4px" }}
      >
        {identifier}
      </span>
      <span className="min-w-0 max-w-[240px] truncate font-sans text-[11px] font-medium text-fg/90">
        {issue.title}
      </span>
      {onRemove ? (
        <button
          type="button"
          className="rounded-full text-current/55 transition-colors hover:bg-fg/[0.06] hover:text-current"
          title={`Remove ${identifier}`}
          aria-label={`Remove ${identifier}`}
          onClick={(event) => {
            event.stopPropagation();
            onRemove(chatContextAttachmentKey(attachment));
          }}
        >
          <X size={10} weight="bold" />
        </button>
      ) : null}
    </span>
  );
}

function JiraIssueContextChip({
  attachment,
  onRemove,
  onOpen,
}: {
  attachment: AgentChatContextAttachment;
  onRemove?: (key: string) => void;
  onOpen?: (attachment: AgentChatContextAttachment) => void;
}) {
  if (attachment.type !== "jira_issue") return null;
  const issue = attachment.issue;
  const title = [issue.key, issue.title, issue.statusName].filter(Boolean).join(" - ");
  return (
    <span
      className={cn(
        "ade-liquid-glass-pill group inline-flex max-w-full items-center gap-2 rounded-[var(--chat-radius-pill)] border px-2.5 py-1.5 text-[10px] transition-colors",
        onOpen ? "cursor-pointer" : "",
      )}
      title={title}
      data-testid="jira-issue-context-chip"
      onClick={onOpen ? () => onOpen(attachment) : undefined}
    >
      <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded bg-white/[0.08]">
        <JiraMark size={11} />
      </span>
      <span className="shrink-0 rounded bg-white/[0.08] px-1 font-mono text-[10px] font-semibold text-fg/85">
        {issue.key}
      </span>
      <span className="min-w-0 max-w-[240px] truncate font-sans text-[11px] font-medium text-fg/90">
        {issue.title}
      </span>
      {onRemove ? (
        <button
          type="button"
          className="rounded-full text-current/55 transition-colors hover:bg-white/[0.06] hover:text-current"
          title={`Remove ${issue.key}`}
          aria-label={`Remove ${issue.key}`}
          onClick={(event) => {
            event.stopPropagation();
            onRemove(chatContextAttachmentKey(attachment));
          }}
        >
          <X size={10} weight="bold" />
        </button>
      ) : null}
    </span>
  );
}

function ImageAttachmentPreview({
  attachment,
  toneClassName,
  initialPreviewUrl,
  machinePin,
  accepted = false,
  annotation = null,
  onRemove,
  onFocusPrompt,
  highlighted,
  onHoverChange,
}: {
  attachment: AgentChatFileRef;
  toneClassName: string;
  initialPreviewUrl?: string | null;
  machinePin: OpenProjectBinding | null;
  accepted?: boolean;
  /** Set for a staged image the user may still mark up. */
  annotation?: ChatAttachmentAnnotateCallbacks | null;
  onRemove?: (path: string) => void;
  onFocusPrompt?: () => void;
} & LinkedHoverProps) {
  const [dataUrl, setDataUrl] = useState<string | null>(initialPreviewUrl ?? null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  const name = attachmentName(attachment.path);
  const preview = useAttachmentPreview({
    path: attachment.path,
    title: name,
    pin: machinePin,
    fallbackImageDataUrl: dataUrl,
    annotation,
  });

  // The read is keyed on the pin's identity, not the object, so a re-created
  // pin for the same machine does not read the image again.
  const machinePinRef = useRef(machinePin);
  machinePinRef.current = machinePin;
  // A personal chat's attachments live in its own store, which only its own
  // API can read; a project runtime would refuse the path.
  const personalReader = useChatImageReader();
  const personalReaderRef = useRef(personalReader);
  personalReaderRef.current = personalReader;
  useEffect(() => {
    let cancelled = false;
    setDataUrl(initialPreviewUrl ?? null);
    setPreviewFailed(false);
    if (initialPreviewUrl) {
      return () => {
        cancelled = true;
      };
    }
    const reader = personalReaderRef.current;
    readAttachmentImageDataUrl(attachment.path, machinePinRef.current, { reader })
      .then((result) => {
        if (!cancelled) setDataUrl(result.dataUrl);
      })
      .catch(() => {
        if (!cancelled) setPreviewFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [attachment.path, initialPreviewUrl, machinePin?.key]);

  useEffect(() => {
    if (copyState === "idle") return;
    const timeout = window.setTimeout(() => setCopyState("idle"), 1200);
    return () => window.clearTimeout(timeout);
  }, [copyState]);

  const copyImage = async (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    try {
      // Copy the bytes already shown: the file may be on another machine or
      // in a personal chat's store, where this computer's reader cannot go.
      if (dataUrl) await copyPictureToClipboard(dataUrl);
      else await window.ade.app.writeClipboardImage(attachment.path);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  };

  let copyTitle: string;
  switch (copyState) {
    case "copied":
      copyTitle = "Copied";
      break;
    case "failed":
      copyTitle = "Copy failed";
      break;
    default:
      copyTitle = `Copy ${name}`;
      break;
  }

  return (
    <>
      <div
        className={cn(
          "group/image relative h-14 w-14 shrink-0 overflow-hidden rounded-md border p-0 text-left transition-[color,background-color,box-shadow] focus:outline-none focus:ring-1 focus:ring-white/25",
          toneClassName,
          highlighted ? LINKED_HOVER_CLASS : null,
        )}
        data-chat-attachment-path={attachment.path}
        {...linkedHoverHandlers(onHoverChange)}
      >
        <button
          type="button"
          className="block h-full w-full p-0 focus:outline-none focus:ring-1 focus:ring-white/30"
          title={`Open ${name}`}
          aria-label={`Open ${name}`}
          data-chat-image-attachment-focus-target="true"
          onKeyDown={(event) => handleImageAttachmentKeyDown(event, {
            onRemove: onRemove ? () => onRemove(attachment.path) : undefined,
            onFocusPrompt,
          })}
          onClick={preview.open}
        >
          {dataUrl ? (
            <img
              src={dataUrl}
              alt={name}
              className="h-full w-full object-cover"
              draggable={false}
              // A host without a TIFF/HEIC decoder sends the original bytes,
              // which this renderer cannot draw: fall back to the placeholder.
              onError={() => {
                setDataUrl(null);
                setPreviewFailed(true);
              }}
            />
          ) : (
            <span className="flex h-full w-full items-center justify-center bg-black/18 text-current/60">
              <Image size={18} weight="bold" />
            </span>
          )}
        </button>
        {previewFailed ? (
          <span className="absolute inset-x-1 bottom-1 truncate rounded bg-black/65 px-1 py-0.5 text-center text-[8px] text-white/75">
            No preview
          </span>
        ) : null}
        {accepted ? (
          <span
            className="pointer-events-none absolute bottom-0.5 right-0.5 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full bg-emerald-500 text-white shadow-sm"
            title="Sent to the agent"
            aria-label="Sent to the agent"
            data-testid="chat-image-attachment-accepted"
          >
            <Check size={8} weight="bold" />
          </span>
        ) : null}
        <span className="pointer-events-none absolute inset-0 flex items-start justify-end gap-1 bg-black/0 p-1 opacity-0 transition-opacity group-hover/image:bg-black/35 group-hover/image:opacity-100 group-focus-within/image:bg-black/35 group-focus-within/image:opacity-100">
          <button
            type="button"
            className="pointer-events-auto inline-flex h-5 w-5 items-center justify-center rounded border border-fg/10 bg-black/70 text-white/80 transition-colors hover:bg-black hover:text-white"
            title={copyTitle}
            aria-label={`Copy ${name}`}
            onClick={copyImage}
          >
            <Copy size={11} weight="bold" />
          </button>
          {annotation && !previewFailed ? (
            <button
              type="button"
              className="pointer-events-auto absolute bottom-1 left-1 inline-flex h-5 w-5 items-center justify-center rounded border border-fg/10 bg-black/70 text-white/80 transition-colors hover:bg-black hover:text-white"
              title={`Annotate ${name}`}
              aria-label={`Annotate ${name}`}
              onClick={(event) => {
                event.stopPropagation();
                preview.openAnnotate();
              }}
            >
              <PencilSimple size={11} weight="bold" />
            </button>
          ) : null}
          {onRemove ? (
            <button
              type="button"
              className="pointer-events-auto inline-flex h-5 w-5 items-center justify-center rounded border border-fg/10 bg-black/70 text-white/80 transition-colors hover:bg-black hover:text-white"
              title={`Remove ${name}`}
              aria-label={`Remove ${name}`}
              onClick={(event) => {
                event.stopPropagation();
                onRemove(attachment.path);
              }}
            >
              <X size={11} weight="bold" />
            </button>
          ) : null}
        </span>
      </div>
      {preview.element}
    </>
  );
}

function PendingImageAttachmentPreview({
  attachment,
  toneClassName,
  onRemove,
  onRetry,
  onFocusPrompt,
}: {
  attachment: ChatAttachmentPendingImage;
  toneClassName: string;
  onRemove?: (id: string) => void;
  onRetry?: (id: string) => void;
  onFocusPrompt?: () => void;
}) {
  const failed = Boolean(attachment.error);
  return (
    <div
      className={cn(
        "group/image relative h-14 w-14 shrink-0 overflow-hidden rounded-md border p-0 text-left transition-colors focus:outline-none focus:ring-1 focus:ring-white/25",
        toneClassName,
        failed && "border-amber-400/45",
      )}
      title={failed ? attachment.error ?? undefined : `Attaching ${attachment.name}`}
      aria-label={failed ? `${attachment.name} didn't attach` : `Attaching ${attachment.name}`}
      data-chat-pending-attachment-id={attachment.id}
      data-chat-pending-attachment-failed={failed ? "true" : undefined}
      role="status"
      tabIndex={0}
      data-chat-image-attachment-focus-target="true"
      onKeyDown={(event) => handleImageAttachmentKeyDown(event, {
        onRemove: onRemove ? () => onRemove(attachment.id) : undefined,
        onFocusPrompt,
      })}
    >
      {attachment.previewUrl ? (
        <img
          src={attachment.previewUrl}
          alt={`${attachment.name} preview`}
          className={cn("h-full w-full object-cover", failed ? "opacity-45" : "opacity-80")}
          draggable={false}
        />
      ) : (
        <span className="flex h-full w-full items-center justify-center bg-black/18 text-current/60">
          <Image size={18} weight="bold" />
        </span>
      )}
      {failed ? (
        onRetry ? (
          <button
            type="button"
            className="absolute inset-x-1 bottom-1 inline-flex items-center justify-center gap-0.5 rounded bg-black/75 px-1 py-0.5 text-[8px] font-medium text-amber-100 transition-colors hover:bg-black"
            title={`Try attaching ${attachment.name} again`}
            aria-label={`Try attaching ${attachment.name} again`}
            onClick={() => onRetry(attachment.id)}
          >
            <ArrowClockwise size={8} weight="bold" />
            Retry
          </button>
        ) : null
      ) : (
        <span className="pointer-events-none absolute inset-x-1 bottom-1 truncate rounded bg-black/65 px-1 py-0.5 text-center text-[8px] text-white/75">
          Saving
        </span>
      )}
      {failed ? (
        <span className="pointer-events-none absolute left-1 top-1 inline-flex text-amber-300 drop-shadow" aria-hidden>
          <WarningCircle size={13} weight="fill" />
        </span>
      ) : null}
      {onRemove ? (
        <button
          type="button"
          className="absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded border border-fg/10 bg-black/70 text-white/80 transition-colors hover:bg-black hover:text-white"
          title={failed ? `Remove ${attachment.name}` : `Cancel ${attachment.name}`}
          aria-label={failed ? `Remove ${attachment.name}` : `Cancel ${attachment.name}`}
          onClick={() => onRemove(attachment.id)}
        >
          <X size={11} weight="bold" />
        </button>
      ) : null}
    </div>
  );
}

/**
 * Every non-image attachment, as one chip: type icon, middle-truncated name,
 * human size when known, remove ×.
 *
 * Size is shown only when the caller knows it. The composer does — it staged
 * the file and has the `File.size` — but a chip re-rendered from transcript
 * history has only a path, and statting every attachment of every past message
 * would be a per-chip round trip (two, on a remote machine) to render one
 * label. The chip degrades to name-only rather than paying that, or worse,
 * flashing a number in late.
 */
function FileAttachmentChip({
  attachment,
  toneClassName,
  sizeBytes,
  machinePin,
  onRemove,
  onFocusPrompt,
  highlighted,
  onHoverChange,
}: {
  attachment: AgentChatFileRef;
  toneClassName: string;
  sizeBytes?: number;
  machinePin: OpenProjectBinding | null;
  onRemove?: (path: string) => void;
  onFocusPrompt?: () => void;
} & LinkedHoverProps) {
  const name = attachmentName(attachment.path);
  const preview = useAttachmentPreview({ path: attachment.path, title: name, pin: machinePin });
  const onOpen = preview.open;
  const laneId = useChatRuntimeScope().laneId;
  const mimeType = attachment.type === "image-url" ? undefined : attachment.mimeType;
  if (!onRemove && isInlineAudioAttachment(attachment.path, mimeType)) {
    return (
      <>
        <ChatInlineAudio
          name={name}
          attachmentPath={attachment.path}
          mimeType={mimeType}
          pin={machinePin}
          laneId={laneId}
          onOpen={onOpen}
        />
        {preview.element}
      </>
    );
  }
  const { icon: Icon, color } = getFileIcon(name);
  const sizeLabel = typeof sizeBytes === "number" && Number.isFinite(sizeBytes)
    ? formatAttachmentSize(sizeBytes)
    : null;
  return (
    <>
    <span
      className={cn(
        "ade-liquid-glass-pill group inline-flex max-w-full cursor-pointer items-center gap-2 rounded-[var(--chat-radius-pill)] border px-2.5 py-1.5 transition-[color,background-color,box-shadow] focus:outline-none focus:ring-1 focus:ring-white/25",
        toneClassName,
        highlighted ? LINKED_HOVER_CLASS : null,
      )}
      data-chat-attachment-path={attachment.path}
      {...linkedHoverHandlers(onHoverChange)}
      title={sizeLabel ? `${name} — ${sizeLabel}` : name}
      role="button"
      aria-label={`Open ${name}`}
      tabIndex={0}
      data-testid="chat-file-attachment-chip"
      data-chat-image-attachment-focus-target="true"
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          event.stopPropagation();
          onOpen();
          return;
        }
        handleImageAttachmentKeyDown(event, {
          onRemove: onRemove ? () => onRemove(attachment.path) : undefined,
          onFocusPrompt,
        });
      }}
    >
      <Icon size={13} weight="bold" style={{ color }} className="shrink-0" />
      <span className="min-w-0 max-w-[240px] truncate text-[11px] font-medium text-fg/85">
        {middleTruncateFilename(name)}
      </span>
      {sizeLabel ? (
        <span className="shrink-0 text-[10px] tabular-nums text-current/45">{sizeLabel}</span>
      ) : null}
      {onRemove ? (
        <button
          type="button"
          className="shrink-0 rounded-full text-current/45 transition-colors hover:bg-fg/[0.06] hover:text-current"
          title={`Remove ${name}`}
          aria-label={`Remove ${name}`}
          onClick={(event) => {
            event.stopPropagation();
            onRemove(attachment.path);
          }}
        >
          <X size={10} weight="bold" />
        </button>
      ) : null}
    </span>
    {preview.element}
    </>
  );
}

function ImageUrlAttachmentChip({
  path,
  url,
  label,
  toneClassName,
  onRemove,
  onFocusPrompt,
  highlighted,
  onHoverChange,
}: {
  path: string;
  url: string;
  label: string;
  toneClassName: string;
  onRemove?: (path: string) => void;
  onFocusPrompt?: () => void;
} & LinkedHoverProps) {
  const [imageFailed, setImageFailed] = useState(false);
  return (
    <span
      className={cn(
        "ade-liquid-glass-pill group inline-flex max-w-full items-center gap-2 rounded-[var(--chat-radius-pill)] px-2 py-1 transition-[color,background-color,box-shadow] focus:outline-none focus:ring-1 focus:ring-white/25",
        toneClassName,
        highlighted ? LINKED_HOVER_CLASS : null,
      )}
      data-chat-attachment-path={path}
      {...linkedHoverHandlers(onHoverChange)}
      title={url}
      tabIndex={0}
      data-chat-image-attachment-focus-target="true"
      onKeyDown={(event) => handleImageAttachmentKeyDown(event, {
        onRemove: onRemove ? () => onRemove(path) : undefined,
        onFocusPrompt,
      })}
    >
      {imageFailed ? (
        <Globe size={12} weight="bold" />
      ) : (
        <img
          src={url}
          alt={label}
          loading="lazy"
          draggable={false}
          onError={() => setImageFailed(true)}
          className="h-8 w-8 shrink-0 rounded-sm border border-fg/10 bg-black/30 object-cover"
        />
      )}
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="max-w-[220px] truncate text-[11px] font-medium">{label}</span>
      </span>
      {onRemove ? (
        <button
          type="button"
          className="rounded-full text-current/45 transition-colors hover:bg-fg/[0.06] hover:text-current"
          title={`Remove ${label}`}
          aria-label={`Remove ${label}`}
          onClick={() => onRemove(path)}
        >
          <X size={10} weight="bold" />
        </button>
      ) : null}
    </span>
  );
}

type ChatAttachmentTrayProps = {
  attachments: AgentChatFileRef[];
  contextAttachments?: AgentChatContextAttachment[];
  pendingImageAttachments?: ChatAttachmentPendingImage[];
  imagePreviewUrls?: Record<string, string | undefined>;
  /**
   * Staged sizes by path. The composer knows them from the `File` it staged;
   * a tray rendered from transcript history does not, and chips render
   * name-only there rather than statting every past attachment.
   */
  attachmentSizes?: Record<string, number | undefined>;
  /**
   * Machine that owns these attachments. The preview popup reads the file
   * through the Files API with this pin, so an attachment staged on a paired
   * host opens from that host instead of resolving a same-named path here.
   */
  machinePin?: OpenProjectBinding | null;
  mode: ChatSurfaceMode;
  /** The message carrying these attachments reached the agent: image previews get a check. */
  accepted?: boolean;
  onRemove?: (path: string) => void;
  onRemoveContext?: (key: string) => void;
  onOpenContext?: (attachment: AgentChatContextAttachment) => void;
  onRemovePendingImageAttachment?: (id: string) => void;
  /** Tries a pending image whose save failed again. */
  onRetryPendingImageAttachment?: (id: string) => void;
  onFocusPrompt?: () => void;
  /** Path whose inline composer chip is hovered; that tray item lights up. */
  highlightedPath?: string | null;
  /** Hovering a tray item reports its path (null on leave), for the reverse glow. */
  onHoverAttachment?: (path: string | null) => void;
  /**
   * Stable draft IDs, index-aligned with `attachments`. Used as the tray item
   * key, so re-staging a marked-up image under a new path keeps its tile (and
   * its open preview popup) mounted instead of remounting it mid-save.
   */
  attachmentDraftIds?: readonly string[];
  /** Re-stage a marked-up image onto the same attachment. Set: image previews offer Annotate. */
  onAnnotateAttachment?: (target: ChatAttachmentAnnotateTarget, result: ChatAttachmentAnnotateResult) => Promise<void>;
  /** Put an attachment's pre-markup bytes back. */
  onRevertAttachmentAnnotation?: (target: ChatAttachmentAnnotateTarget) => Promise<void>;
  /** True when the attachment has pre-markup bytes to go back to. */
  canRevertAttachmentAnnotation?: (target: ChatAttachmentAnnotateTarget) => boolean;
  className?: string;
};

export const ChatAttachmentTray = forwardRef<HTMLDivElement, ChatAttachmentTrayProps>(function ChatAttachmentTray({
  attachments,
  contextAttachments = [],
  pendingImageAttachments = [],
  imagePreviewUrls = {},
  attachmentSizes = {},
  machinePin = null,
  mode,
  accepted = false,
  onRemove,
  onRemoveContext,
  onOpenContext,
  onRemovePendingImageAttachment,
  onRetryPendingImageAttachment,
  onFocusPrompt,
  highlightedPath = null,
  onHoverAttachment,
  attachmentDraftIds,
  onAnnotateAttachment,
  onRevertAttachmentAnnotation,
  canRevertAttachmentAnnotation,
  className,
}, ref) {
  if (!attachments.length && !contextAttachments.length && !pendingImageAttachments.length) return null;

  let chipTone: string;
  switch (mode) {
    case "resolver":
      chipTone = "border-orange-400/18 bg-orange-500/10 text-orange-100";
      break;
    default:
      chipTone = "border-[color:color-mix(in_srgb,var(--chat-accent)_22%,transparent)] bg-[color:color-mix(in_srgb,var(--chat-accent)_10%,transparent)] text-fg/82";
      break;
  }

  return (
    <div
      ref={ref}
      className={cn("flex flex-wrap items-center gap-2 px-4 py-3", className)}
      data-chat-attachment-tray="true"
    >
      {contextAttachments.map((attachment) => (
        <ContextAttachmentChip
          key={chatContextAttachmentKey(attachment)}
          attachment={attachment}
          onRemove={onRemoveContext}
          onOpen={onOpenContext}
        />
      ))}
      {pendingImageAttachments.map((attachment) => (
        <PendingImageAttachmentPreview
          key={attachment.id}
          attachment={attachment}
          toneClassName={chipTone}
          onRemove={onRemovePendingImageAttachment}
          onRetry={onRetryPendingImageAttachment}
          onFocusPrompt={onFocusPrompt}
        />
      ))}
      {attachments.map((attachment, index) => {
        const draftId = attachmentDraftIds?.[index] ?? null;
        const itemKey = draftId ?? attachment.path;
        const highlighted = highlightedPath === attachment.path;
        const onHoverChange = onHoverAttachment
          ? (hovered: boolean) => onHoverAttachment(hovered ? attachment.path : null)
          : undefined;
        if (attachment.type === "image-url") {
          const label = (() => {
            try {
              const parsed = new URL(attachment.url);
              return parsed.hostname || attachment.url;
            } catch {
              return attachmentName(attachment.url);
            }
          })();
          return (
            <ImageUrlAttachmentChip
              key={itemKey}
              path={attachment.path}
              url={attachment.url}
              label={label}
              toneClassName={chipTone}
              onRemove={onRemove}
              onFocusPrompt={onFocusPrompt}
              highlighted={highlighted}
              onHoverChange={onHoverChange}
            />
          );
        }
        if (attachment.type === "image") {
          const target: ChatAttachmentAnnotateTarget = { id: draftId, path: attachment.path };
          const annotation: ChatAttachmentAnnotateCallbacks | null = onAnnotateAttachment
            ? {
                onSave: (result) => onAnnotateAttachment(target, result),
                canRevertToOriginal: canRevertAttachmentAnnotation?.(target) ?? false,
                onRevertToOriginal: onRevertAttachmentAnnotation
                  ? () => onRevertAttachmentAnnotation(target)
                  : undefined,
              }
            : null;
          return (
            <ImageAttachmentPreview
              key={itemKey}
              attachment={attachment}
              toneClassName={chipTone}
              initialPreviewUrl={imagePreviewUrls[attachment.path]}
              machinePin={machinePin}
              accepted={accepted}
              annotation={annotation}
              onRemove={onRemove}
              onFocusPrompt={onFocusPrompt}
              highlighted={highlighted}
              onHoverChange={onHoverChange}
            />
          );
        }
        return (
          <FileAttachmentChip
            key={itemKey}
            attachment={attachment}
            toneClassName={chipTone}
            sizeBytes={attachmentSizes[attachment.path]}
            machinePin={machinePin}
            onRemove={onRemove}
            onFocusPrompt={onFocusPrompt}
            highlighted={highlighted}
            onHoverChange={onHoverChange}
          />
        );
      })}
    </div>
  );
});
