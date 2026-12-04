import React, { useEffect, useState } from "react";
import { ChatTeardropText, Quotes, Smiley, Ticket } from "@phosphor-icons/react";
import { formatChatOutputContextBlock } from "../../../shared/chatOutputContext";
import type { ChatReactionEmoji } from "../../../shared/types/chat";
import { cn } from "../ui/cn";
import { ViewportOverlayPortal } from "../ui/ViewportOverlayHost";
import { useSelectionAnchor } from "../ui/useSelectionAnchor";
import { readAssistantOutputSelection, type AssistantOutputSelection } from "./assistantOutputSelection";
import { ReactionEmojiPalette } from "./ChatMessageReactions";

/** The floating toolbar on reply content: this selection toolbar and the image/video buttons. */
export const REPLY_TOOLBAR_CLASS =
  "pointer-events-auto absolute inline-flex items-stretch overflow-hidden rounded-md border border-fg/[0.1] bg-[color:color-mix(in_srgb,var(--chat-panel-bg-strong,#1a1524)_94%,black_6%)] text-fg/85 shadow-[0_12px_32px_rgba(0,0,0,0.42)] backdrop-blur-xl";
export const REPLY_TOOLBAR_BUTTON_CLASS =
  "inline-flex items-center gap-1.5 px-2 py-1 font-sans text-[11px] font-medium transition-colors";

function resolveAssistantReactKey(output: HTMLElement): string | null {
  const host = output.closest<HTMLElement>("[data-assistant-react-key]");
  const key = host?.dataset.assistantReactKey?.trim();
  return key || null;
}

export function AssistantOutputSelectionToolbar({
  rootRef,
  onAddToChat,
  onComment,
  onCreateIssue,
  onReactSelection,
}: {
  rootRef: { current: HTMLElement | null };
  onAddToChat?: (text: string) => void;
  /** Starts a Linear or GitHub issue from the selected text. */
  onCreateIssue?: (text: string) => void;
  /** Opens a comment on the selection. Absent where comments are not offered. */
  onComment?: (selection: AssistantOutputSelection) => void;
  /** Reacts to the selected part of a scout message with an emoji. */
  onReactSelection?: (targetKey: string, quote: string, emoji: ChatReactionEmoji) => void;
}) {
  const enabled = Boolean(onAddToChat || onComment || onCreateIssue || onReactSelection);
  const [reactOpen, setReactOpen] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [anchor, clear] = useSelectionAnchor(
    enabled,
    () => readAssistantOutputSelection(rootRef.current),
    (onAddToChat ? 118 : 0) + (onComment ? 78 : 0) + (onCreateIssue ? 108 : 0) + (onReactSelection ? 82 : 0),
  );

  // Reset expanded emoji strip whenever selection changes or clears.
  const selectedText = anchor?.selection.text ?? "";
  useEffect(() => {
    setReactOpen(false);
    setShowMore(false);
  }, [selectedText]);

  const reactKey = anchor && onReactSelection ? resolveAssistantReactKey(anchor.selection.output) : null;
  // Comments hang off finished replies only; a streaming one is still changing.
  const state = anchor
    ? { ...anchor, canComment: Boolean(anchor.selection.output.dataset.threadCommentKey), reactKey }
    : null;

  if (!state || !enabled) return null;

  const keepSelection = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <ViewportOverlayPortal layer="popover">
      <div
        data-testid="assistant-output-selection-toolbar"
        className="pointer-events-auto absolute flex flex-col items-start gap-1.5"
        style={{ left: state.left, top: state.top }}
        onMouseDown={keepSelection}
      >
        <div className={cn("ade-assistant-add-to-chat", REPLY_TOOLBAR_CLASS, "relative")}>
          {onAddToChat ? (
            <button
              type="button"
              data-testid="assistant-output-add-to-chat"
              className={cn(REPLY_TOOLBAR_BUTTON_CLASS, "hover:bg-fg/[0.07]")}
              title="Quote this in your message"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                const block = formatChatOutputContextBlock(state.selection.text);
                if (block) onAddToChat(block);
                clear();
              }}
            >
              <Quotes size={13} weight="fill" className="text-[var(--chat-accent)]" aria-hidden />
              Add to chat
            </button>
          ) : null}
          {state.reactKey && onReactSelection ? (
            <button
              type="button"
              data-testid="assistant-output-react"
              className={cn(
                REPLY_TOOLBAR_BUTTON_CLASS,
                onAddToChat && "border-l border-fg/[0.08]",
                reactOpen ? "bg-fg/[0.1] text-fg" : "hover:bg-fg/[0.07]",
              )}
              title="React to this part"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setReactOpen((prev) => !prev);
              }}
            >
              <Smiley size={13} weight="regular" className="text-[var(--chat-accent)]" aria-hidden />
              React
            </button>
          ) : null}
          {onComment ? (
            <button
              type="button"
              data-testid="assistant-output-comment"
              disabled={!state.canComment}
              className={cn(
                REPLY_TOOLBAR_BUTTON_CLASS,
                (onAddToChat || (state.reactKey && onReactSelection)) && "border-l border-fg/[0.08]",
                state.canComment ? "hover:bg-fg/[0.07]" : "cursor-not-allowed text-fg/35",
              )}
              title={state.canComment ? "Leave a comment here. It goes with your next message." : "Wait for the turn to end to comment on this reply."}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                if (!state.canComment) return;
                onComment(state.selection);
                clear();
              }}
            >
              <ChatTeardropText size={13} weight="fill" className={state.canComment ? "text-[var(--chat-accent)]" : undefined} aria-hidden />
              {state.canComment ? "Comment" : "Wait for turn"}
            </button>
          ) : null}
          {onCreateIssue ? (
            <button
              type="button"
              data-testid="assistant-output-create-issue"
              className={cn(
                REPLY_TOOLBAR_BUTTON_CLASS,
                (onAddToChat || onComment || (state.reactKey && onReactSelection)) && "border-l border-fg/[0.08]",
                "hover:bg-fg/[0.07]",
              )}
              title="Start a Linear or GitHub issue from this text"
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onCreateIssue(state.selection.text);
                clear();
              }}
            >
              <Ticket size={13} weight="fill" className="text-[var(--chat-accent)]" aria-hidden />
              Create issue
            </button>
          ) : null}
        </div>
        {reactOpen && state.reactKey && onReactSelection ? (
          <div
            data-testid="assistant-output-react-picker"
            className="rounded-2xl border border-fg/[0.12] bg-surface-overlay p-1.5 shadow-2xl backdrop-blur-xl"
          >
            <ReactionEmojiPalette
              current={null}
              showMore={showMore}
              onToggleMore={() => setShowMore((prev) => !prev)}
              onPick={(emoji) => {
                onReactSelection(state.reactKey!, state.selection.text, emoji);
                clear();
              }}
              compact
            />
          </div>
        ) : null}
      </div>
    </ViewportOverlayPortal>
  );
}
