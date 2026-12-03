import { PARALLEL_CHAT_MAX_ATTACHMENTS } from "../../../shared/types/chat";

export function ChatAttachmentDropOverlay({
  variant,
  parallelChatMode = false,
  kind = "files",
}: {
  variant: "composer" | "pane";
  parallelChatMode?: boolean;
  /** `reference`: a chat/terminal row is being dragged in to become an @-mention. */
  kind?: "files" | "reference";
}) {
  const reference = kind === "reference";
  const compact = variant === "composer";
  const filesDetail = compact && parallelChatMode
    ? `Up to ${PARALLEL_CHAT_MAX_ATTACHMENTS} files, sent to every parallel lane.`
    : "Images and files will be added to this turn.";
  const title = reference ? "Drop to reference" : "Drop files to attach";
  const detail = reference ? "The agent gets a pointer to it and reads what it needs." : filesDetail;
  if (compact) {
    // The composer can be one line tall (the quick prompt pop-up, a narrow
    // pane), so its drop state is a tinted outline with one line of text, not
    // a card that would sit on top of the controls.
    return (
      <div className="flex h-full w-full items-center justify-center rounded-[var(--chat-radius-shell)] bg-[color:color-mix(in_srgb,var(--chat-accent)_12%,rgba(5,5,8,0.62))] px-4 text-center shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--chat-accent)_55%,transparent)] backdrop-blur-[3px]">
        <div className="flex min-w-0 flex-wrap items-baseline justify-center gap-x-2 gap-y-0.5">
          <span className="font-mono text-[length:calc(var(--chat-font-size)*10/14)] uppercase tracking-[0.18em] text-[var(--chat-accent)]">
            {title}
          </span>
          <span className="text-[length:calc(var(--chat-font-size)*11.5/14)] text-fg/70">
            {detail}
          </span>
        </div>
      </div>
    );
  }
  return (
    <div className="flex h-full w-full items-center justify-center bg-[color:color-mix(in_srgb,var(--chat-accent)_10%,rgba(5,5,8,0.58))] backdrop-blur-sm">
      <div className="rounded-[var(--chat-radius-card)] border border-[color:color-mix(in_srgb,var(--chat-accent)_34%,transparent)] bg-card/92 px-6 py-5 text-center shadow-[var(--chat-composer-shadow)]">
        <div className="font-mono text-[length:calc(var(--chat-font-size)*11/14)] uppercase tracking-[0.18em] text-[var(--chat-accent)]">
          {title}
        </div>
        <div className="mt-1 font-sans text-[length:calc(var(--chat-font-size)*12/14)] text-fg/74">
          {detail}
        </div>
      </div>
    </div>
  );
}
